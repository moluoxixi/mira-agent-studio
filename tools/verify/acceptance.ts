import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { check } from '@mira/server/guards'
import { Leases } from '@mira/executor/runner/leases'
import { docker } from './docker.ts'

// Test hooks normally release every service. A cancelled test runner can exit
// before its hooks. Only this stage's label and private lease receipts qualify.
async function clean(dir: string, id: string) {
  const filter = ['--filter', 'label=io.mira.acceptance=' + id]
  const list = async (args: string[]) => {
    const items = (await docker(...args, '--no-trunc', ...filter)).split('\n').filter(Boolean)
    check(
      items.every((s) => /^[0-9a-f]{64}$/.test(s)),
      '无法确认验收资源归属',
    )
    return items
  }
  const containers = ['ps', '-aq'],
    networks = ['network', 'ls', '-q']
  const remaining = await list(containers)
  const groups = await list(networks)
  for (const container of remaining) await docker('rm', '-fv', container).catch(() => {})
  for (const network of groups) await docker('network', 'rm', network).catch(() => {})
  const receipts = new Set(
    readdirSync(dir, { withFileTypes: true, recursive: true })
      .filter((f) => f.isFile() && /^[a-f0-9]{24}\.lease$/.test(f.name))
      .map((f) => f.parentPath),
  )
  for (const folder of receipts) {
    const leases = new Leases(folder, (args) => docker(...args))
    check((await leases.reconcile(false)).size === 0, '仍有工作区待回收')
  }
  check(!(await list(containers)).length && !(await list(networks)).length, '仍有验收资源待回收')
  return remaining.length + groups.length + receipts.size
}

// An independent process group keeps cancellation away from the running Web
// application and other tests. The launcher requires local Unix Docker.
export function testProcess(args: string[], env: NodeJS.ProcessEnv) {
  const id = randomBytes(16).toString('hex')
  const dir = mkdtempSync(join(tmpdir(), 'mira-check-'))
  const child = spawn(process.execPath, args, {
    detached: true,
    env: { ...env, TMPDIR: dir, MIRA_ACCEPTANCE_ID: id },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let stopped = false
  const halt = () => {
    if (stopped) return
    stopped = true
    if (!process.env.NODE_TEST_CONTEXT) console.error('正在停止验收，并回收本次创建的工作区与测试服务…')
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      try {
        process.kill(-child.pid, 'SIGTERM')
      } catch {
        child.kill('SIGTERM')
      }
    }
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const sig of signals) process.on(sig, halt)
  const done = (async () => {
    let rescued = 0
    let status: number | null = null
    let launchError: unknown
    try {
      status = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject)
        child.once('close', resolve)
      })
    } catch (error) {
      launchError = error
    }
    try {
      if (stopped) await wait(750)
      rescued = await clean(dir, id)
      rmSync(dir, { recursive: true, force: true })
    } catch (error) {
      const message =
        '验收清理未完成，请恢复 Docker 后检查标签 io.mira.acceptance=' + id + ' 和临时目录 ' + dir
      if (launchError) throw new AggregateError([launchError, error], message)
      throw Error(message, { cause: error })
    } finally {
      for (const sig of signals) process.off(sig, halt)
    }
    if (launchError) throw launchError
    if (stopped) return 130
    check(!rescued, '测试退出后发现遗留资源，已回收。请检查测试清理逻辑。')
    return status
  })()
  return { child, done, halt, dir, id }
}
