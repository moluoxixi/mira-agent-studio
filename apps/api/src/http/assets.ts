import { Store } from '../infrastructure/storage/store.ts'
import { Controller, Get, All, Inject, Req, Res } from '@nestjs/common'
import type { FastifyReply } from 'fastify'
import { AccessMode } from './routes.ts'
import { readFile } from 'node:fs/promises'
import { resolve, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { allow, check } from '@mira/runner/guards'
import { HTTP, type ApiRequest, type HttpConfig } from './types.ts'

const designRoot = new URL('../../../../docs/设计/', import.meta.url)
const cMaps = new URL('cmaps/', import.meta.resolve('pdfjs-dist/package.json'))
const root = process.env.MIRA_DIST
  ? resolve(process.env.MIRA_DIST)
  : fileURLToPath(new URL('../../../web/dist/', import.meta.url))
const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
}

@Controller()
export class AssetsController {
  @Inject(Store) private readonly store!: Store
  @Inject(HTTP) private readonly config!: HttpConfig

  @Get('api/architecture/*')
  @AccessMode('architecture')
  async architecture(@Req() req: ApiRequest, @Res() reply: FastifyReply) {
    const {
      store,
      config: { inviteOnly },
    } = this
    const { url, ticket } = req.mira
    const actor = store.session(ticket)
    allow(
      actor && store.registry.operator(actor) && (!inviteOnly || store.account(actor).login),
      '请先在此浏览器以部署管理员身份登录',
    )
    const raw = url.pathname.slice('/api/architecture/'.length)
    let file = ''
    try {
      if (!/%2f|%5c/i.test(raw)) file = decodeURIComponent(raw || 'index.html')
    } catch {
      // Malformed paths are not part of the published design.
    }
    const pdf = /^(技术设计|交互设计)\/Mira-\1\.pdf$/u.test(file)
    check(
      pdf ||
        file === 'index.html' ||
        /^(技术设计|交互设计)\/(?:index\.html|\d{2}-[\p{Script=Han}a-zA-Z0-9-]+\/\d{2}-[\p{Script=Han}a-zA-Z0-9-]+\.svg)$/u.test(
          file,
        ),
      '找不到此文档',
      404,
    )
    const resource = new URL(file, designRoot)
    const data = await readFile(resource).catch(() => null)
    check(data, '找不到此文档', 404)

    reply
      .type(pdf ? 'application/pdf' : types[extname(file)])
      .header(
        'Content-Security-Policy',
        "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
      )
      .send(data)
  }

  @All('*')
  @AccessMode('assets')
  async assets(@Req() req: ApiRequest, @Res() reply: FastifyReply) {
    const { options } = this.config
    const path = req.mira.url.pathname
    if (/^\/pdf-cmaps\/[\w.-]+\.bcmap$/.test(path)) {
      const file = new URL(path.split('/')[2], cMaps)
      const data = await readFile(file).catch(() => null)
      check(data, '字符映射不存在', 404)
      reply.type('application/octet-stream').header('Cache-Control', 'public, max-age=86400').send(data)
      return
    }
    if (options.dev) {
      reply.hijack()
      options.dev(req.raw, reply.raw)
      return
    }
    reply.header(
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

    reply
      .type(types[extname(file)])
      .header('Cache-Control', file.startsWith('/assets/') ? 'public, max-age=86400' : 'no-cache')
      .send(data)
  }
}
