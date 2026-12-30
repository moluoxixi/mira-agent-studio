import type { UIMessageChunk } from 'ai'
import type { AnswerSnapshot, JobDetail } from '@mira/contracts/jobs/platform'
import { PlatformError } from '../../../utils/request/platform.ts'
import { activeJob, progressPage, readJob, watchJob } from '../tasks/public.ts'

export type StreamTrace = { seq: number; reconnects: number; length: number }

export type LiveEvents = {
  progress: (state: string) => void
  complete: (job: JobDetail) => void
  trace?: (trace: StreamTrace) => void
}

export async function* replay(
  job: JobDetail,
  flow: LiveEvents,
  signal: AbortSignal,
): AsyncGenerator<UIMessageChunk> {
  const id = job.attemptId
  let after = 0,
    output = '',
    started = false,
    updated = 0
  let partId = id
  let reconnects = 0
  function trace() {
    flow.trace?.({ seq: after, reconnects, length: output.length })
  }
  function* part(snapshot: AnswerSnapshot): Generator<UIMessageChunk> {
    if (snapshot.attemptId !== id || snapshot.updatedMs < updated) return
    if (!snapshot.text.startsWith(output)) {
      // A zero-offset snapshot can correct the prefix. The SDK appends within a text part.
      yield { type: 'text-end', id: partId }
      partId = id + '-' + snapshot.updatedMs
      yield { type: 'text-start', id: partId }
      output = ''
    }
    const delta = snapshot.text.slice(output.length)
    updated = snapshot.updatedMs
    output = snapshot.text
    trace()
    if (delta) yield { type: 'text-delta', id: partId, delta }
  }
  yield { type: 'start', messageId: id }
  yield { type: 'text-start', id }
  if (job.answer) yield* part(job.answer)
  for (; reconnects < 3; reconnects++) {
    if (signal.aborted) return
    try {
      for await (const frame of watchJob(job.jobId, after, signal)) {
        if (signal.aborted) return
        if (frame.name === 'answer') {
          yield* part(frame.data)
        } else {
          const reset = frame.name === 'reset'
          after = reset ? frame.seq : frame.data.seq
          const attempt = reset ? frame.job.attemptId : frame.data.attemptId
          if (attempt === id) {
            started = true
            const state = reset ? frame.job.state : frame.data.type
            flow.progress(state)
            trace()
            // A user decision can be pending while the server keeps the event stream open.
            if (!activeJob(state)) break
          } else if (reset || started) {
            if (job.channel === 'intake' && !output) {
              if (!reset && activeJob(frame.data.type)) continue
              break
            }
            if (job.tool === 'purchase_fulfillment' && !output) break
            throw Error('本轮已经切换执行，请刷新查看最新结果')
          }
        }
      }
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof PlatformError && error.status < 500) throw error
      if (!(error instanceof TypeError || error instanceof DOMException || error instanceof PlatformError))
        throw error
    }
    if (signal.aborted) return
    const saved = await readJob(job.jobId, signal)
    if (signal.aborted) return
    const nextBatch =
      job.channel === 'intake' &&
      saved.channel === 'intake' &&
      !output &&
      !saved.answer &&
      saved.revision > job.revision &&
      saved.state === 'waiting' &&
      saved.files?.length === 13 &&
      job.files?.length === 13 &&
      saved.files.every((file, index) => {
        const original = job.files![index]
        return file.fileId === original.fileId && file.digest === original.digest
      })
    const nextPurchase =
      job.tool === 'purchase_fulfillment' &&
      saved.tool === job.tool &&
      saved.purchaseStep &&
      !output &&
      !saved.answer &&
      saved.revision > job.revision &&
      ['waiting', 'confirm'].includes(saved.state)
    if (
      saved.sessionId !== job.sessionId ||
      saved.round !== job.round ||
      saved.basisId !== job.basisId ||
      saved.agentId !== job.agentId ||
      saved.version !== job.version ||
      saved.revision < job.revision ||
      (saved.attemptId !== id && !nextPurchase && !nextBatch)
    )
      throw Error('执行已更新，请重新加载')
    if (saved.answer) yield* part(saved.answer)
    if (!activeJob(saved.state)) {
      if (signal.aborted) return
      flow.complete(saved)
      if (!saved.answer && output) throw Error('执行未正常办结，临时回答已清除')
      yield { type: 'text-end', id: partId }
      yield { type: 'finish' }
      return
    }
    // A disconnect may drop a whole event or half a character. Catch up without replaying the question.
    const page = await progressPage(job.jobId, after, signal)
    if (signal.aborted) return
    after = page.reset ? page.lastSeq : (page.items.at(-1)?.seq ?? after)
    if (page.answer) yield* part(page.answer)
    trace()
  }
  throw Error('进度连接中断，请重新连接原任务')
}
