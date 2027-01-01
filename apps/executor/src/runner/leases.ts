import { mkdirSync, readdirSync, readFileSync, writeFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { check, digest } from '@mira/server/guards'

type Command = (args: string[]) => Promise<string>
const marker = (nonce: string) => digest(nonce).slice(0, 24)
// A restart can straddle a worker upgrade. Keep both shipped image labels, and
// still require the exact image and random lease recorded by this instance.
const workerLabels = new Set(['dsh-0.2.3a3-execd-1.1.0', 'mira-0.4.0-execd-1.1.0'])

// Per-instance receipts are outside backups. A restored database on another
// machine can inspect pending audit rows but cannot remove the original workers.
export class Leases {
  private dir: string
  private docker: Command
  private current = new Set<string>()
  private sweeping?: Promise<Set<string>>
  constructor(dir: string, docker: Command) {
    this.dir = dir
    this.docker = docker
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  issue(image: string) {
    const nonce = randomBytes(12).toString('hex')
    writeFileSync(join(this.dir, nonce + '.lease'), image, { flag: 'wx', mode: 0o600 })
    this.current.add(nonce)
    return { nonce, receipt: marker(nonce) }
  }
  private files() {
    return readdirSync(this.dir)
      .filter((f) => /^[a-f0-9]{24}\.lease$/.test(f))
      .map((f) => f.slice(0, 24))
  }
  count() {
    return this.files().filter((n) => !this.current.has(n)).length
  }
  private async verify(nonce: string) {
    const path = join(this.dir, nonce + '.lease')
    const image = readFileSync(path, 'utf8')
    check(/^sha256:[a-f0-9]{64}$/.test(image))
    const args = ['ps', '-aq', '--no-trunc', '--filter', 'label=mira-lease=' + nonce]
    const id = await this.docker(args)
    if (id) {
      check(/^[a-f0-9]{64}$/.test(id))
      const entry = JSON.parse(await this.docker(['inspect', '--type=container', id]))[0]
      check(
        entry.Id === id &&
          entry.Image === image &&
          entry.Config.Labels?.['mira-lease'] === nonce &&
          workerLabels.has(entry.Config.Labels?.['io.mira.worker']),
      )
      await this.docker(['rm', '-f', id]).catch(() => {})
      check(!(await this.docker(args)))
    }
    unlinkSync(path)
  }
  async finish(nonce: string) {
    try {
      await this.verify(nonce)
      return true
    } catch {
      return false
    } finally {
      this.current.delete(nonce)
    }
  }
  async reconcile(needAudit: boolean) {
    if (this.sweeping) return this.sweeping
    this.sweeping = this.sweep(needAudit).finally(() => {
      this.sweeping = undefined
    })
    return this.sweeping
  }
  private async sweep(needAudit: boolean) {
    for (const nonce of this.files()) {
      if (!this.current.has(nonce)) await this.verify(nonce).catch(() => {})
    }
    const pending = new Set(this.files().map(marker))
    if (needAudit) {
      const rows = await this.docker([
        'ps',
        '-a',
        '--no-trunc',
        '--filter',
        'label=mira-lease',
        '--format',
        '{{.ID}} {{.Label "mira-lease"}}',
      ])
      for (const row of rows.split('\n').filter(Boolean)) {
        const [id, nonce] = row.split(' ')
        check(/^[a-f0-9]{64}$/.test(id) && nonce)
        pending.add(digest(id).slice(0, 16))
        pending.add(marker(nonce))
      }
    }
    return pending
  }
}
