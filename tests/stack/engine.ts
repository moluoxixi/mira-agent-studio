import { docker } from '../../tools/verify/docker.ts'
export { docker } from '../../tools/verify/docker.ts'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import type { TestContext } from 'node:test'
import { makeRunner } from '@mira/executor/runner/controller'

const images = JSON.parse(
  readFileSync(new URL('../../tools/deploy/stack/images.json', import.meta.url), 'utf8'),
) as Record<string, string>

const acceptance = process.env.MIRA_ACCEPTANCE_ID
const runLabel =
  acceptance && /^[0-9a-f]{32}$/.test(acceptance) ? ['--label', 'io.mira.acceptance=' + acceptance] : []
const nonce = () => randomBytes(5).toString('hex')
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
  await ensureImage('redis', console.log)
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
  sandbox() {
    const s = makeRunner(this.root, 'opensandbox')!
    this.after(() => s.shutdown())
    return s
  }
  async service() {
    const image = 'redis'
    const { ref, pin } = await ensureImage(image, (msg) => this.t.diagnostic(msg))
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
    const name = this.label + '-' + image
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
      image,
      '--memory',
      '160m',
      '--log-opt',
      'max-size=4m',
      '--log-opt',
      'max-file=1',
      pin,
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
    console.log('启动 ' + ref.split('@')[0])
    return { id }
  }
}
