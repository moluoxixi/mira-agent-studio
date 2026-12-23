import { Jobs, deliveryState, eventPage, waitForEvent } from '../modules/jobs/public.ts'
import { Store } from '../infrastructure/storage/store.ts'
import { once } from 'node:events'
import { Controller, Get, Inject, Req, Res } from '@nestjs/common'
import type { FastifyReply } from 'fastify'
import { AccessMode, Call } from '../http/routes.ts'
import { allow, AppError, check } from '@mira/runner/guards'
import { terminalJob } from '@mira/domain/job-events'
import { encodeFrame as frame, parseCursor, type AnswerFrame } from '@mira/contracts/jobs/events'
import { current, header } from '../http/common.ts'
import { HTTP, type HttpConfig, type MemberCall, type ApiRequest } from '../http/types.ts'

function integer(raw: string) {
  const value = parseCursor(raw)
  check(value !== undefined, '事件游标无效')
  return value
}

@Controller('api/jobs')
export class JobEventsController {
  @Inject(Store) private readonly store!: Store
  @Inject(Jobs) private readonly jobs!: Jobs
  @Inject(HTTP) private readonly config!: HttpConfig
  private readonly subscribers = new Map<string, number>()
  private count = 0

  @Get(':team/:job/events')
  @AccessMode('events')
  async events(
    @Req() req: ApiRequest,
    @Res() reply: FastifyReply,
    @Call() { user, url, signal }: MemberCall,
  ) {
    const { jobs, store } = this
    const { subscribers } = this
    const site = header(req, 'sec-fetch-site'),
      origin = header(req, 'origin')
    allow((!site || site === 'same-origin') && (!origin || origin === url.origin))
    const team = req.params.team,
      job = req.params.job
    // Event subscriptions bypass the POST body guard. Refresh the request-local
    // library grant from the route before each page and after a durable flush.
    const authorize = async () => {
      check(current(req, store, this.config.inviteOnly) === user, '登录已失效', 401)
      store.space(user, team)
      await store.enterprise!.prepare(team, user, signal)
    }
    const read = () => {
      store.control?.assertOnline()
      check(current(req, this.store, this.config.inviteOnly) === user, '登录已失效', 401)
      return jobs.read(user, team, job)
    }
    const params = url.searchParams
    check(
      ['after_seq', 'limit'].every((key) => params.getAll(key).length <= 1),
      '请只提供一个游标和页长',
    )
    let after = integer(header(req, 'last-event-id') ?? params.get('after_seq') ?? '0')
    const limit = integer(params.get('limit') ?? '64')
    check(limit > 0 && limit <= 100, '每次可读取 1 到 100 条事件')
    const stream = header(req, 'accept')
      ?.split(',')
      .some((v) => v.split(';')[0].trim() === 'text/event-stream')
    const res = reply.raw
    check(
      !stream || (this.count < 256 && (subscribers.get(user) || 0) < 8),
      '订阅过多，请关闭空闲页面后重试',
      429,
    )
    let answer = '',
      attempt = 0,
      lastWrite = 0
    if (stream) {
      this.count++
      subscribers.set(user, (subscribers.get(user) || 0) + 1)
    }
    try {
      while (!signal.aborted && !res.destroyed) {
        // Pin the event page and answer before the commit barrier. A newer
        // projection written during that await belongs to the next iteration.
        if (store.enterprise) await authorize()
        if (signal.aborted || res.destroyed) break
        const item = read()
        const page = eventPage(store.db, item, after, limit)
        if (!stream && terminalJob(item.status)) page.delivery = deliveryState(store, item)
        if (store.control) {
          await store.control.flush()
          if (store.enterprise && !signal.aborted && !res.destroyed) await authorize()
          if (signal.aborted || res.destroyed) break
          if (read().updated !== item.updated) continue
        }
        if (!stream) {
          req.mira.delivered = true
          reply.send(page)
          return
        }
        if (!res.headersSent) {
          reply.hijack()
          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'X-Accel-Buffering': 'no',
            'Cache-Control': 'no-store, no-transform',
          })
        }
        let batch = page.reset
          ? frame('reset', { oldest: page.oldest, head: page.head }, page.oldest ? page.oldest - 1 : 0)
          : ''
        for (const e of page.events) batch += frame('job', e, e.seq)
        after = page.next
        if (!page.more) {
          if (item.answer !== answer || attempt !== item.attempt || page.reset) {
            const offset =
              !page.reset && attempt === item.attempt && item.answer.startsWith(answer) ? answer.length : 0
            const delta: AnswerFrame = {
              attempt: item.attempt,
              offset,
              text: item.answer.slice(offset),
              updated: item.updated,
            }
            batch += frame('answer', delta)
            attempt = item.attempt
            answer = item.answer
          }
          if (terminalJob(item.status)) batch += frame('end', { head: page.head, status: item.status })
          if (!batch && Date.now() - lastWrite >= 10000) batch = ': heartbeat\n\n'
        }
        if (batch) {
          lastWrite = Date.now()
          if (!res.write(batch)) {
            try {
              await once(res, 'drain', { signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) })
            } catch {
              res.destroy()
              break
            }
          }
        }
        if (page.more) continue
        if (terminalJob(item.status)) break
        await waitForEvent(store.db, team, job, after, signal)
      }
    } catch (error) {
      if (!res.headersSent) throw error
      if (
        !res.destroyed &&
        !signal.aborted &&
        error instanceof AppError &&
        [401, 403, 404, 409].includes(error.status)
      )
        res.write(frame('revoked', {}))
    } finally {
      if (stream) {
        this.count--
        const left = subscribers.get(user)! - 1
        if (left) subscribers.set(user, left)
        else subscribers.delete(user)
      }
    }
    if (!res.destroyed && !res.writableEnded) res.end()
  }
}
