import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allow, check } from '../core.ts'
import type { HandlerContext, Services } from './types.ts'

export const releaseReport = new URL('../../docs/Mira功能验收.html', import.meta.url)
const root = process.env.MIRA_DIST
  ? resolve(process.env.MIRA_DIST)
  : fileURLToPath(new URL('../../dist/', import.meta.url))
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
}

export function architecture({ store, inviteOnly }: Services) {
  return async (c: HandlerContext) => {
    const { url, ticket } = c.var
    const actor = store.session(ticket)
    allow(
      actor && store.registry.operator(actor) && (!inviteOnly || store.account(actor).login),
      '请先在此浏览器以部署管理员身份登录',
    )
    const path = url.pathname.slice('/api/architecture/'.length)
    const file = path === 'current/' ? 'current/index.html' : path || 'index.html'
    const report = file === 'acceptance.html'
    const pdf = file === 'current/mira-architecture.pdf'
    check(
      report || pdf || /^(?:current\/)?(?:index\.html|\d{2}-[a-z0-9-]+\.svg)$/.test(file),
      '找不到此文档',
      404,
    )
    const resource = report ? releaseReport : new URL('../../docs/architecture/' + file, import.meta.url)
    const data = await readFile(resource).catch(() => null)
    check(data, '找不到此文档', 404)

    return new Response(data, {
      headers: {
        'Content-Type': pdf ? 'application/pdf' : types[extname(file)],
        'Content-Security-Policy':
          "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      },
    })
  }
}
export function assets({ options }: Services) {
  return async (c: HandlerContext) => {
    const path = c.var.url.pathname
    if (/^\/pdf-cmaps\/[\w.-]+\.bcmap$/.test(path)) {
      const file = fileURLToPath(
        new URL('../../node_modules/pdfjs-dist/cmaps/' + path.split('/')[2], import.meta.url),
      )
      const data = await readFile(file).catch(() => null)
      check(data, '字符映射不存在', 404)
      return new Response(data, {
        headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=86400' },
      })
    }
    if (options.dev) {
      options.dev(c.env.incoming, c.env.outgoing)
      return RESPONSE_ALREADY_SENT
    }
    c.env.outgoing.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    )
    const file = path === '/' ? '/index.html' : path
    check(
      /^\/(?:assets\/)?[a-zA-Z0-9._-]+$/.test(file) && Object.hasOwn(types, extname(file)),
      '找不到文件',
      404,
    )
    const data = await readFile(resolve(root, '.' + file)).catch(() => null)
    check(data, '请运行 npm run build 生成前端文件', 404)

    return new Response(data, {
      headers: {
        'Content-Type': types[extname(file)],
        'Cache-Control': file.startsWith('/assets/') ? 'public, max-age=86400' : 'no-cache',
      },
    })
  }
}
