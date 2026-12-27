import { createServer, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import {
  body,
  cookie,
  Denied,
  ensure,
  equal,
  escape,
  id,
  page,
  readPrivate,
  seconds,
  secret,
  setCookie,
  sha,
  unique,
} from '../../shared/src/authority.ts'
import {
  authorize,
  definitions,
  digest,
  discover,
  settings,
  start,
  writing,
  type Task,
  type Tool,
} from './client.ts'

const names: Record<string, string> = {
  done: '已出库',
  pending: '等待企业审批',
  approved: '已同意，等待仓库执行',
  denied: '库存不足',
  rejected: '已驳回',
  cancelled: '已撤销',
}
const button = (name: string, text: string) =>
  '<button name="action" value="' + name + '">' + text + '</button>'
const field = (name: string, value: string) =>
  '<input type="hidden" name="' + name + '" value="' + escape(value) + '">'
const go = (res: ServerResponse, location = '/') => {
  res.writeHead(303, { location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' })
  res.end()
}
const sku = z.string().regex(/^[A-Z0-9][A-Z0-9_-]{1,31}$/)
function draft(form: Record<string, string>): Task {
  const type = z
    .enum(['stock_lookup', 'stock_availability', 'submit_outbound', 'get_outbound', 'cancel_outbound'])
    .parse(form.type)
  const args: Record<string, string | number> = {}
  if (type === 'get_outbound') args.operationId = id.parse(form.operationId)
  else if (type === 'cancel_outbound') args.original = id.parse(form.operationId)
  else {
    args.sku = sku.parse(form.sku.trim().toUpperCase())
    if (type === 'submit_outbound')
      args.quantity = z.coerce.number().int().min(1).max(20).parse(form.quantity)
  }
  return { id: secret(), type, args, phase: 'draft', revision: 0 }
}
type Session = Awaited<ReturnType<typeof authorize>> & { tasks: Map<string, Task> }
function cards(tasks: Task[], form: string) {
  const latest = new Map<string, Record<string, unknown>>()
  for (const t of tasks) {
    if (t.type === 'get_outbound' && t.result?.operationId && !latest.has(String(t.result.operationId)))
      latest.set(String(t.result.operationId), t.result)
    if (t.type === 'cancel_outbound' && t.result?.status === 'cancelled')
      latest.set(String(t.args.original), t.result)
  }
  return tasks
    .map((t) => {
      const record =
        t.type === 'submit_outbound' && t.result
          ? (latest.get(String(t.result.operationId)) ?? t.result)
          : t.result
      const value = t.args.sku
        ? escape(t.args.sku) + (t.args.quantity ? ' × ' + escape(t.args.quantity) : '')
        : escape(t.args.operationId ?? t.args.original)
      const title = '<hr><strong>' + definitions[t.type].label + ' · ' + value + '</strong>'
      const controls = form + field('task', t.id)
      switch (t.phase) {
        case 'draft':
        case 'expired':
          return (
            title +
            '<p>' +
            (writing(t) ? '请核对原操作。业务授权不会代替企业审批。' : '按当前仓储权限读取。') +
            '</p>' +
            controls +
            button('confirm', t.phase === 'draft' ? '本人确认' : '重新确认') +
            button('discard', '放弃') +
            '</form>'
          )
        case 'waiting':
          return (
            title +
            '<p>核对授权网址和请求范围，办理后返回这里。</p><a target="_blank" rel="noopener noreferrer" href="' +
            escape(t.link) +
            '">' +
            escape(t.link) +
            '</a>' +
            controls +
            button('status', '检查授权') +
            button('cancel', '取消本次授权') +
            '</form>'
          )
        case 'ready':
          return (
            title +
            '<p>已授权，尚未发送请求。</p>' +
            controls +
            button('continue', '继续办理') +
            button('cancel', '取消本次授权') +
            '</form>'
          )
        case 'busy':
          return title + '<p>正在处理，请稍后刷新。</p>'
        case 'cancelled':
          return title + '<p>已取消本次办理。</p>'
        case 'uncertain':
          return (
            title +
            '<p>结果尚未核实，请勿重复申请。</p>' +
            controls +
            button('recover', '按原申请核对') +
            '</form>'
          )
        case 'done': {
          if (record?.available !== undefined)
            return (
              title +
              '<p>' +
              (record.warehouse ? escape(record.warehouse) + ' · ' : '') +
              escape(record.name ?? record.sku) +
              ' · 可用 ' +
              escape(record.available) +
              ' ' +
              escape(record.unit) +
              '</p>'
            )
          if (!record) return title
          return (
            title +
            '<p>' +
            escape(names[String(record.status)] ?? '待核对') +
            '<br>操作编号 ' +
            escape(t.result?.operationId) +
            (record.application ? '<br>企业申请号 ' + escape(record.application) : '') +
            (record.receipt
              ? '<br>回执号 ' +
                escape(record.receipt) +
                ' · 库存 ' +
                escape(record.before) +
                ' → ' +
                escape(record.after)
              : '') +
            '</p>' +
            (t.type === 'submit_outbound' && !record.receipt
              ? form +
                field('type', 'get_outbound') +
                field('operationId', String(record.operationId)) +
                button('prepare', '查询此单') +
                '</form>'
              : '')
          )
        }
      }
    })
    .join('')
}
export async function servePortal(raw: unknown) {
  const c = settings.parse(raw),
    meta = await discover(c)
  const db = new DatabaseSync(join(c.folder, 'portal.sqlite'))
  db.exec(
    'PRAGMA busy_timeout=5000;CREATE TABLE IF NOT EXISTS requests(id TEXT PRIMARY KEY,tenant TEXT NOT NULL,app TEXT NOT NULL,actor TEXT NOT NULL,tool TEXT NOT NULL,args TEXT NOT NULL,digest TEXT NOT NULL,created INTEGER NOT NULL) STRICT',
  )
  const flows = new Map<string, { browser: string; verifier: string; expires: number }>(),
    sessions = new Map<string, Session>()
  const server = createServer({ requestTimeout: 15000 }, async (req, res) => {
    try {
      const u = new URL(req.url!, c.origin)
      ensure(req.headers.host === new URL(c.origin).host && u.origin === c.origin, 403)
      for (const [k, v] of flows) if (v.expires <= seconds()) flows.delete(k)
      for (const [k, v] of sessions) if (v.until <= seconds()) sessions.delete(k)
      const token = sha(cookie(req, 'p_session')),
        s = sessions.get(token)
      if (req.method === 'GET' && u.pathname === '/callback') {
        const q = unique(u.searchParams),
          key = sha(q.state ?? ''),
          flow = flows.get(key)
        ensure(flow && flow.browser === sha(cookie(req, 'p_login_' + key)), 403)
        flows.delete(key)
        ensure(q.code && !q.error && (!q.iss || q.iss === c.issuer), 403)
        const login = await authorize(c, meta, q.code, flow.verifier)
        const tasks = new Map<string, Task>()
        for (const row of db
          .prepare(
            'SELECT * FROM requests WHERE tenant=? AND app=? AND actor=? ORDER BY created DESC LIMIT 30',
          )
          .all(c.tenant, c.application, login.actor)
          .reverse()) {
          const task: Task = {
            id: String(row.id),
            type: row.tool as Tool,
            phase: 'uncertain',
            args: JSON.parse(String(row.args)),
            revision: 0,
          }
          ensure(writing(task) && row.digest === digest(task), 503, 'request_mismatch')
          tasks.set(task.id, task)
        }
        const session = secret()
        sessions.delete(token)
        sessions.set(sha(session), { ...login, tasks })
        setCookie(res, c.origin, 'p_session', session, login.until - seconds())
        return go(res)
      }
      ensure(u.pathname === '/' && !u.search, 404)
      if (req.method === 'GET') {
        const csrf = secret()
        const form = '<form method="post">' + field('csrf', csrf)
        setCookie(res, c.origin, 'p_form', csrf, 300)
        if (!s)
          return page(
            res,
            '采购门户',
            '<p>通过企业授权访问仓储系统，查询库存、申请出库或核对回执。</p>' +
              form +
              button('login', '企业授权登录') +
              '</form>',
            200,
            c.issuer,
          )
        const available = await s.tools().catch((e) => {
          sessions.delete(token)
          throw e
        })
        const options = (Object.keys(definitions) as Tool[])
          .filter((k) => available.includes(k))
          .map((k) => '<option value="' + k + '">' + definitions[k].label + '</option>')
          .join('')
        return page(
          res,
          '采购门户',
          `<small>${escape(c.tenant)} · ${escape(s.actor)} · 外部代办</small>
     ${form}<label>操作<select name="type">${options}</select></label>
     <label>商品编码<input name="sku" maxlength="32" placeholder="查询或申请时填写，例如 MILK-01"></label>
     <label>出库数量<input type="number" name="quantity" value="1" min="1" max="20"></label>
     <label>原操作编号<input name="operationId" maxlength="96" placeholder="查单或撤销时填写"></label>
     ${button('prepare', '核对操作')}</form>
     <p><a href="/">刷新进度</a></p>
     ${cards([...s.tasks.values()].filter((t) => available.includes(t.type) || ((t.phase === 'uncertain' || t.phase === 'done') && writing(t) && available.includes('get_outbound'))).reverse(), form)}
     <hr>${form}${button('logout', '退出门户')}</form>`,
        )
      }
      ensure(
        req.method === 'POST' &&
          req.headers.origin === c.origin &&
          req.headers['content-type']?.split(';')[0] === 'application/x-www-form-urlencoded',
        403,
      )
      const form = unique(new URLSearchParams(await body(req)))
      ensure(form.csrf && equal(cookie(req, 'p_form'), form.csrf), 403)
      if (form.action === 'login') {
        ensure(flows.size < 2048 && sessions.size < 2048, 429)
        const state = secret(),
          verifier = secret(),
          browser = secret()
        flows.set(sha(state), { browser: sha(browser), verifier, expires: seconds() + 300 })
        setCookie(res, c.origin, 'p_login_' + sha(state), browser, 300)
        return go(res, start(c, meta, state, verifier))
      }
      if (form.action === 'logout') {
        sessions.delete(token)
        setCookie(res, c.origin, 'p_session', '', 0)
        return go(res)
      }
      ensure(s, 401)
      if (form.action === 'prepare') {
        const t = draft(form)
        ensure((await s.tools()).includes(t.type) && s.tasks.size < 100, 403)
        s.tasks.set(t.id, t)
      } else {
        const t = s.tasks.get(form.task)
        ensure(t, 404)
        const allowed = await s.tools()
        ensure(allowed.includes(form.action === 'recover' ? 'get_outbound' : t.type), 403)
        if (form.action === 'discard' && ['draft', 'expired'].includes(t.phase)) t.phase = 'cancelled'
        else {
          if (form.action === 'confirm' && writing(t) && t.phase === 'draft') {
            db.prepare('INSERT INTO requests VALUES(?,?,?,?,?,?,?,?)').run(
              t.id,
              c.tenant,
              c.application,
              s.actor,
              t.type,
              JSON.stringify(t.args),
              digest(t),
              Date.now(),
            )
          }
          try {
            await s.act(t, form.action)
          } catch (e) {
            if (t.phase === 'busy') t.phase = writing(t) ? 'uncertain' : 'cancelled'
            throw e
          }
        }
      }
      return go(res)
    } catch (e) {
      const status = e instanceof Denied ? e.status : e instanceof z.ZodError ? 400 : 503
      if (status === 401) sessions.delete(sha(cookie(req, 'p_session')))
      if (e instanceof Denied && e.message === 'target_authorization_unavailable')
        return page(
          res,
          '目标业务授权暂不可用',
          '<p>请联系接入管理员检查登记和服务状态。已提交的申请请先查单。</p><a href="/">返回采购门户</a>',
          503,
        )
      page(
        res,
        status === 401 ? '请重新登录' : status === 400 ? '请检查填写内容' : '未能核实本次操作',
        '<p>请核对当前权限、授权有效期和原单进度。已提交的申请请先查单。</p><a href="/">返回采购门户</a>',
        status,
      )
    }
  })
  server.listen(Number(new URL(c.origin).port) || 443, '127.0.0.1')
  await once(server, 'listening')
  return {
    close: async () => {
      if (!server.listening) return
      await new Promise<void>((resolve) => server.close(() => resolve()))
      db.close()
    },
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  await servePortal(readPrivate(process.env.PORTAL_CONFIG ?? '.data/portal.json'))
}
