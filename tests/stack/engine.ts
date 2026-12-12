import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, chmodSync } from 'node:fs'
import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import type { TestContext } from 'node:test'
import { makeRunner, localDocker } from '../../server/controller.ts'
import { dockerEnv } from '../../server/sandbox.ts'

const file = promisify(execFile)
const images = JSON.parse(
  readFileSync(new URL('../../deploy/stack/images.json', import.meta.url), 'utf8'),
) as Record<string, string>
const { host, config } = localDocker()
const env = dockerEnv(host, config)
const acceptance = process.env.MIRA_ACCEPTANCE_ID
const runLabel =
  acceptance && /^[0-9a-f]{32}$/.test(acceptance) ? ['--label', 'io.mira.acceptance=' + acceptance] : []
export const secret = () => randomBytes(24).toString('hex')
export const nonce = () => secret().slice(0, 10)
export async function until<T>(
  name: string,
  fn: () => Promise<T | undefined | false>,
  ms = 120000,
  step = 500,
) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const result = await fn()
    if (result) return result
    await wait(step)
  }
  throw Error('等待超时 · ' + name)
}
export const live = (url: string, ms?: number, expect = (r: Response) => r.ok) =>
  until(
    url,
    async () => {
      try {
        const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(4000) })
        await r.body?.cancel()
        return expect(r)
      } catch {
        return false
      }
    },
    ms,
  )
export async function listen(server: Server, port = 0) {
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port
}
export async function close(server: Server) {
  if (!server.listening) return
  await new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeIdleConnections()
  })
}
export async function docker(...args: string[]) {
  return (
    await file('docker', args, { env, timeout: args[0] === 'pull' ? 2100000 : 60000, maxBuffer: 4194304 })
  ).stdout.trim()
}
// Resolve missing dependencies outside timed scenarios. Every service is still pinned at launch.
async function ensureImage(image: string, report: (msg: string) => void) {
  const ref = images[image]
  if (!ref || !/@sha256:[a-f0-9]{64}$/.test(ref)) throw Error('缺少固定镜像 ' + image)
  const pin = ref.split('@')[1]
  const available = async () =>
    (await docker('image', 'inspect', pin, '--format', '{{.Id}}').catch(() => '')) === pin
  if (!(await available())) {
    report('准备 ' + ref.split('@')[0])
    await docker('pull', ref)
    if (!(await available())) throw Error('镜像校验未通过 ' + image)
  }
  return { ref, pin }
}
export async function prepareComponents() {
  const list = Object.keys(images)
  console.log('核对完整联调需要的 ' + list.length + ' 个固定镜像。首次准备需要较多空间和下载时间。')
  for (const name of list) await ensureImage(name, console.log)
  console.log('联调镜像已就绪。')
}
type Settings = {
  alias?: string
  env?: Record<string, string>
  cmd?: string[]
  flags?: string[]
  mem?: number
  ports?: number[]
  mounts?: [string, string][]
  publish?: Record<number, number>
}
export type Service = {
  id: string
  port: (internal: number) => number
  url: string
  name: string
  remove: () => Promise<void>
}
export class Lab {
  readonly label = 'mira-test-' + nonce()
  readonly root = mkdtempSync(join(tmpdir(), this.label + '-'))
  private cleanup: (() => void | Promise<void>)[] = []
  private network = ''
  private t: TestContext
  private closing?: Promise<void>
  constructor(t: TestContext) {
    this.t = t
    process.umask(0o077)
    this.t.after(() => this.close())
  }
  after(fn: () => void | Promise<void>) {
    this.cleanup.push(fn)
  }
  close() {
    return (this.closing ??= (async () => {
      const failures: unknown[] = []
      for (const undo of this.cleanup.reverse())
        try {
          await undo()
        } catch (e) {
          failures.push(e)
        }
      if (this.network) {
        try {
          await docker('network', 'rm', this.network)
        } catch (e) {
          failures.push(e)
        }
      }
      rmSync(this.root, { recursive: true, force: true })
      if (failures.length) throw Error(this.label + ' 有 ' + failures.length + ' 个验收资源未能正常回收')
    })())
  }
  file(name: string, data: string, readable = false) {
    if (!/^[\w.-]+$/.test(name)) throw Error('无效文件名')
    const path = join(this.root, name)
    writeFileSync(path, data, { mode: 0o600 })
    // Only non-root service containers need read access. Parent directory is mode 0700.
    if (readable) chmodSync(path, 0o644)
    return path
  }
  tls() {
    const key = join(this.root, 'server.key'),
      crt = join(this.root, 'server.crt')
    const cfg = this.file(
      'cert.cnf',
      [
        '[req]',
        'prompt=no',
        'distinguished_name=dn',
        'x509_extensions=ext',
        '[dn]',
        'CN=localhost',
        '[ext]',
        'subjectAltName=IP:127.0.0.1,DNS:localhost,DNS:host.docker.internal',
        'basicConstraints=critical,CA:TRUE',
        'keyUsage=critical,digitalSignature,keyEncipherment,keyCertSign',
        'extendedKeyUsage=serverAuth',
      ].join('\n') + '\n',
    )
    const brew = '/opt/homebrew/opt/openssl@3/bin/openssl'
    execFileSync(
      existsSync(brew) ? brew : 'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '2',
        '-config',
        cfg,
        '-keyout',
        key,
        '-out',
        crt,
      ],
      { stdio: 'ignore' },
    )
    chmodSync(key, 0o644)
    chmodSync(crt, 0o644)
    const before = getCACertificates('default')
    setDefaultCACertificates([...before, readFileSync(crt, 'utf8')])
    this.after(() => setDefaultCACertificates(before))
    return { key, crt }
  }
  sandbox() {
    const s = makeRunner(this.root, 'opensandbox')!
    this.after(() => s.shutdown())
    return s
  }
  async image(image: string) {
    return ensureImage(image, (msg) => this.t.diagnostic(msg))
  }
  async service(image: string, opts: Settings = {}): Promise<Service> {
    const { ref, pin } = await this.image(image)
    if (!this.network) {
      this.network = await docker(
        'network',
        'create',
        '--label',
        'io.mira.lab=' + this.label,
        ...runLabel,
        this.label,
      )
    }
    const alias = opts.alias || image
    const name = this.label + '-' + alias
    const values = Object.entries(opts.env || {}).map(([k, v]) => {
      if (!/^[\w.]+$/.test(k) || /[\r\n\0]/.test(v)) throw Error('不支持的环境字段 ' + k)
      return k + '=' + v
    })
    const envfile = this.file(alias + '.env', values.join('\n') + '\n')
    const ports = opts.ports || []
    const id = await docker(
      'run',
      '-d',
      '--rm',
      '--pull=never',
      '--name',
      name,
      '--label',
      'io.mira.lab=' + this.label,
      ...runLabel,
      '--network',
      this.network,
      '--network-alias',
      alias,
      '--env-file',
      envfile,
      '--memory',
      String(opts.mem || 1024) + 'm',
      '--log-opt',
      'max-size=4m',
      '--log-opt',
      'max-file=1',
      ...ports.flatMap((p) => ['-p', '127.0.0.1:' + (opts.publish?.[p] || '') + ':' + p]),
      ...(opts.mounts || []).flatMap(([src, target]) => [
        '--mount',
        'type=bind,source=' + src + ',target=' + target + ',readonly',
      ]),
      ...(opts.flags || []),
      pin,
      ...(opts.cmd || []),
    )
    if (!/^[0-9a-f]{64}$/.test(id)) throw Error('未能获得容器标识')
    let removed = false
    const remove = async () => {
      if (removed) return
      const active = await docker(
        'ps',
        '-aq',
        '--no-trunc',
        '--filter',
        'id=' + id,
        '--filter',
        'label=io.mira.lab=' + this.label,
      )
      if (active === id) await docker('rm', '-fv', id)
      removed = true
    }
    this.after(remove)
    const mapping = new Map<number, number>()
    for (const port of ports) {
      const target = await docker('port', id, String(port) + '/tcp')
      if (!/^127\.0\.0\.1:\d+$/.test(target)) throw Error('验收服务需要绑定回环地址')
      mapping.set(port, Number(target.split(':')[1]))
    }
    console.log('启动 ' + ref.split('@')[0])
    return {
      id,
      name,
      port: (n) => mapping.get(n)!,
      url: ports.length ? 'http://127.0.0.1:' + mapping.get(ports[0]) : '',
      remove,
    }
  }
}
