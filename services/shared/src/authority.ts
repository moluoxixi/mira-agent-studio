import { createHash, randomBytes, timingSafeEqual, createCipheriv, createDecipheriv } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { z } from 'zod'

export class Denied extends Error {
  readonly status: number
  constructor(status: number, code: string) {
    super(code)
    this.status = status
  }
}
export function ensure(value: unknown, status = 400, code = 'invalid_request'): asserts value {
  if (!value) throw new Denied(status, code)
}
export const id = z.string().regex(/^[A-Za-z0-9_-]{1,96}$/)
export const url = z.url().refine((value) => {
  const u = new URL(value)
  return (
    !u.hash &&
    !u.search &&
    !u.username &&
    !u.password &&
    (u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1'))
  )
})
export const baseUrl = url.refine((v) => new URL(v).origin === v)
export const key = z.string().regex(/^[a-zA-Z0-9_-]{43}$/)
export const secret = () => randomBytes(32).toString('base64url')
export const sha = (s: string) => createHash('sha256').update(s).digest('base64url')
export const seconds = () => Math.floor(Date.now() / 1000)
export const equal = (a: string, b: string) => timingSafeEqual(Buffer.from(sha(a)), Buffer.from(sha(b)))
export const basic = (client: string, password: string) =>
  'Basic ' + Buffer.from(client + ':' + password).toString('base64')
export function readPrivate(path: string) {
  const s = lstatSync(path)
  ensure(
    s.isFile() && !(s.mode & 0o077) && (!process.getuid || process.getuid() === s.uid),
    500,
    'private_file_required',
  )
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

export function seal(secret: string, context: string, data: unknown) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(secret, 'base64url'), iv)
  cipher.setAAD(Buffer.from(context))
  const out = Buffer.concat([cipher.update(JSON.stringify(data), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), out])
}
export function open<T>(secret: string, context: string, data: Uint8Array): T {
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(secret, 'base64url'), data.subarray(0, 12))
  cipher.setAAD(Buffer.from(context))
  cipher.setAuthTag(data.subarray(12, 28))
  return JSON.parse(Buffer.concat([cipher.update(data.subarray(28)), cipher.final()]).toString('utf8'))
}

// A second SQLite file is kept outside of the restorable business database.
// The rollback journal covers both files in one commit. A restored snapshot
// without the corresponding current witness must never be auto-initialized.
export class FencedDatabase {
  readonly db: DatabaseSync
  private readonly fence: string
  private readonly identity: bigint
  constructor(file: string, fence: string, create: boolean) {
    ensure(
      file !== fence && existsSync(file) === !create && existsSync(fence) === !create,
      503,
      'recovery_required',
    )
    this.db = new DatabaseSync(file)
    this.fence = fence
    try {
      this.db.exec(
        'PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON',
      )
      this.db.prepare('ATTACH DATABASE ? AS witness').run(fence)
      this.db.exec('PRAGMA witness.journal_mode=DELETE; PRAGMA witness.synchronous=FULL')
      if (create) {
        this.db.exec(
          'BEGIN IMMEDIATE; CREATE TABLE watermark(id TEXT PRIMARY KEY,revision INTEGER NOT NULL) STRICT; CREATE TABLE witness.watermark(id TEXT PRIMARY KEY,revision INTEGER NOT NULL) STRICT;',
        )
        this.db.prepare('INSERT INTO watermark VALUES(?,0)').run(secret())
        this.db.exec('INSERT INTO witness.watermark SELECT * FROM main.watermark; COMMIT')
      }
      this.identity = lstatSync(fence, { bigint: true }).ino
      this.check()
    } catch (e) {
      this.db.close()
      throw e
    }
  }
  check() {
    ensure(
      existsSync(this.fence) &&
        lstatSync(this.fence, { bigint: true }).ino === this.identity &&
        this.db
          .prepare(
            'SELECT 1 FROM main.watermark m JOIN witness.watermark w ON w.id=m.id AND m.revision=w.revision',
          )
          .get(),
      503,
      'recovery_required',
    )
  }
  write<T>(action: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      this.check()
      const result = action()
      ensure(!(result instanceof Promise), 500, 'sync_transaction_required')
      this.db.exec(
        'UPDATE main.watermark SET revision=revision+1; UPDATE witness.watermark SET revision=revision+1; COMMIT',
      )
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
}
export async function body(req: IncomingMessage, max = 32768) {
  const parts: Buffer[] = []
  let size = 0
  for await (const bytes of req) {
    size += bytes.length
    ensure(size <= max, 413, 'too_large')
    parts.push(bytes)
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts))
}
export function unique(p: URLSearchParams) {
  ensure(new Set(p.keys()).size === p.size)
  return Object.fromEntries(p)
}
export async function json(req: IncomingMessage): Promise<unknown> {
  ensure(req.headers['content-type']?.split(';')[0] === 'application/json', 415)
  try {
    return JSON.parse(await body(req))
  } catch {
    throw new Denied(400, 'invalid_json')
  }
}
export function reply(res: ServerResponse, status: number, data: unknown) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}
export function authorityServer(handle: (req: IncomingMessage, res: ServerResponse) => Promise<unknown>) {
  return createServer({ requestTimeout: 15000 }, (req, res) => {
    void handle(req, res).catch(() => {
      if (res.headersSent || res.destroyed) res.destroy()
      else reply(res, 503, { error: 'temporarily_unavailable' })
    })
  })
}

export function failure(res: ServerResponse, error: unknown) {
  if (res.headersSent) {
    res.destroy()
    return
  }
  if (error instanceof Denied) return reply(res, error.status, { error: error.message })
  if (error instanceof z.ZodError) return reply(res, 400, { error: 'invalid_request' })
  reply(res, 503, { error: 'temporarily_unavailable' })
}
export function escape(value: unknown) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}
export function page(res: ServerResponse, title: string, markup: string, status = 200, redirectOrigin = '') {
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' " +
      redirectOrigin +
      "; frame-ancestors 'none'; base-uri 'none'",
  })
  res.end(`<!DOCTYPE html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
 <title>${escape(title)}</title><style>
 *{box-sizing:border-box}body{background:#f4f6fa;font:15px/1.6 system-ui;color:#15283b;margin:0}
 main{width:min(92%,490px);margin:9vh auto;padding:32px;background:white;border-radius:16px;box-shadow:0 4px 24px #1628420d;border:1px solid #dce4ed;overflow-wrap:anywhere}
 h1{margin:0 0 18px;font-size:23px}p{color:#485c71}label{display:block;margin:0 0 14px}
 input,button,select{background:white;color:inherit;padding:10px 14px;border:1px solid #ccd6e1;border-radius:8px;font:inherit}input,select{width:100%}
 button{cursor:pointer;margin:10px 6px 0 0}button:first-of-type{background:#1851bd;border-color:#1851bd;color:white}
 small{color:#536881}a{color:#194eb8}hr{border:0;border-top:1px solid #e1e6ec;margin:22px 0}
 </style><main><h1>${escape(title)}</h1>${markup}</main></html>`)
}
export function cookie(req: IncomingMessage, name: string) {
  return (
    req.headers.cookie
      ?.split(/;\s*/)
      .find((s) => s.startsWith(name + '='))
      ?.slice(name.length + 1) ?? ''
  )
}
export function setCookie(res: ServerResponse, base: string, name: string, value: string, ttl: number) {
  res.setHeader(
    'set-cookie',
    name +
      '=' +
      value +
      '; Path=/; Max-Age=' +
      ttl +
      '; HttpOnly; SameSite=Lax' +
      (base.startsWith('https:') ? '; Secure' : ''),
  )
}
