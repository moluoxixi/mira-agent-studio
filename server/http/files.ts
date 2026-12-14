import { Hono } from 'hono'
import { AppError, allow, check, list, text } from '../core.ts'
import { uploadFile } from '../file-assets.ts'
import { original, exported } from '../file-delivery.ts'
import { reply } from './common.ts'
import { overload } from './pressure.ts'
import type { Services, Web, HandlerContext } from './types.ts'

function filename(c: HandlerContext) {
  try {
    return decodeURIComponent(c.req.header('x-mira-name') || '')
  } catch {
    throw new AppError('原件名称格式不正确')
  }
}

export function receive({ store, admission }: Services) {
  return async (c: HandlerContext) => {
    if (admission.busy()) return overload(c)
    check(c.req.header('content-type') === 'application/octet-stream', '需要原始文件', 415)
    const { user, ticket, login } = c.var
    return reply(
      await uploadFile(
        store,
        {
          team: c.req.header('x-mira-team') || '',
          actor: user,
          login,
          name: filename(c),
          kind: c.req.header('x-mira-kind') || '',
          textHash: c.req.header('x-mira-text-sha256') || '',
          size: Number(c.req.header('content-length')),
        },
        c.env.incoming.iterator({ destroyOnReturn: false }),
        c.req.raw.signal,
        () => allow(store.session(ticket) === user),
      ),
    )
  }
}

export function fileRoutes({ store, jobs }: Services) {
  const app = new Hono<Web>()
  app.post('/files/discard', (c) => {
    const { login, user, input } = c.var
    const ids = list(input.uploads, (v) => text(v), 16)
    const remove = store.db.prepare("DELETE FROM fileAssets WHERE id=? AND actor=? AND login=? AND target=''")
    store.atomic(() => {
      for (const id of ids) remove.run(id, user, login)
    })
    return reply({ ok: true })
  })
  for (const [path, read] of [
    ['/files/original', original],
    ['/files/export', exported],
  ] as const) {
    app.post(path, async (c) => {
      const { user, ticket, input } = c.var
      const valid = () => allow(store.session(ticket) === user, '登录已失效，请重新登录')
      const { name, bytes, verify } = await read(jobs, user, input, c.req.raw.signal, valid)
      // The last await (persisting audit/metadata) can race revocation.
      // Recheck before handing bytes to the adapter, including cache hits.
      if (store.control) await store.control.flush()
      verify()
      c.set('delivered', true)
      const safe = encodeURIComponent(
        Buffer.from(name)
          .toString('utf8')
          .replace(/[\\/\x00-\x1f\x7f]/g, '_'),
      ).replace(/['()*]/g, (s) => '%' + s.charCodeAt(0).toString(16))
      return new Response(new Uint8Array(bytes), {
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Disposition': "attachment; filename*=UTF-8''" + safe,
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
      })
    })
  }
  return app
}
