import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { readFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'
import { setTimeout as pause } from 'node:timers/promises'
import { AppError, check, uid } from './guards.ts'
import { Sandboxes, dockerEnv, type SandboxOptions } from './sandbox.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
export const sandboxFolder = resolve(root, '.runtime')
export const runnerReceipt = resolve(sandboxFolder, 'worker.json')
export const controllerBin = resolve(sandboxFolder, 'opensandbox/bin/python')
export function localDocker() {
  const homeSocket = resolve(homedir(), '.docker/run/docker.sock')
  const host =
    process.env.MIRA_DOCKER_HOST ||
    process.env.DOCKER_HOST ||
    'unix://' + (existsSync(homeSocket) ? homeSocket : '/var/run/docker.sock')
  const config = resolve(sandboxFolder, 'docker')
  mkdirSync(config, { recursive: true, mode: 0o700 })
  return { host, config }
}

type Request = { resolve: (value: string) => void; reject: (err: Error) => void }
const offline = () => new AppError('无法连接 OpenSandbox，请启动 Docker 并检查隔离组件。', 503)
// This pipe deliberately has no network listener, generic exec, or user-supplied commands.
// Only per-lease random identifiers cross it. It cannot receive prompts or business keys.
function controller(options: SandboxOptions, dataDir: string) {
  const home = resolve(dataDir, 'execution')
  mkdirSync(home, { recursive: true, mode: 0o700 })
  let processRef: ChildProcessWithoutNullStreams | undefined
  const requests = new Map<string, Request>()
  let shutting = false
  const connect = () => {
    check(!shutting, '隔离控制器正在关闭', 503)
    if (processRef) return processRef
    const proc = spawn(
      controllerBin,
      ['-IBu', resolve(root, 'deploy/sandbox/controller.py'), options.image],
      {
        cwd: home,
        env: { ...dockerEnv(options.host, options.config), HOME: home },
        stdio: 'pipe',
      },
    )
    processRef = proc
    const close = () => {
      if (processRef !== proc) return
      processRef = undefined
      for (const item of requests.values()) item.reject(offline())
      requests.clear()
      proc.stdin.destroy()
      if (proc.exitCode === null) proc.kill()
    }
    proc.stdin.on('error', close)
    proc.stderr.resume()
    proc.on('error', close).on('close', close)
    createInterface({ input: proc.stdout, crlfDelay: Infinity }).on('line', (line) => {
      if (proc !== processRef) return
      try {
        const msg = JSON.parse(line),
          req = requests.get(msg.id)
        if (!req) return
        if (msg.ok === true) req.resolve(msg.ref || '')
        else req.reject(offline())
      } catch {
        close()
      }
    })
    return proc
  }
  options.controller = async (op, nonce) => {
    const cold = !processRef
    const proc = connect(),
      id = uid()
    return new Promise<string>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        requests.delete(id)
      }
      const timer = setTimeout(
        () => {
          cleanup()
          reject(offline())
        },
        cold ? 50000 : 30000,
      )
      requests.set(id, {
        resolve(value) {
          cleanup()
          resolve(value)
        },
        reject(error) {
          cleanup()
          reject(error)
        },
      })
      proc.stdin.write(JSON.stringify({ id, op, nonce }) + '\n')
    })
  }
  options.shutdown = async () => {
    shutting = true
    const proc = processRef
    if (!proc) return
    proc.stdin.end()
    for (let i = 0; i < 60 && proc.exitCode === null && proc.signalCode === null; i++) await pause(100)
    if (proc.exitCode === null && proc.signalCode === null) proc.kill()
  }
}

export function makeRunner(
  dataDir: string,
  mode = process.env.MIRA_SANDBOX || 'opensandbox',
  pinned?: string,
  warm?: SandboxOptions['warm'],
) {
  if (mode === 'text') {
    check(
      !process.env.MIRA_ORIGIN && process.env.MIRA_REQUIRE_LOGIN !== '1',
      '团队入口需要隔离执行环境，请启用 OpenSandbox 或 Docker。',
    )
    return undefined
  }
  check(mode === 'opensandbox' || mode === 'docker', '未知执行方式，支持 opensandbox、docker 或本机 text')
  check(pinned || existsSync(runnerReceipt), '尚未安装隔离组件，请运行 npm run sandbox:setup')
  const image = pinned || JSON.parse(readFileSync(runnerReceipt, 'utf8')).image
  const min = Number(process.env.MIRA_WARM_MIN || 0),
    max = Number(process.env.MIRA_WARM_MAX || min)
  const opts: SandboxOptions = {
    warm: warm ?? (min === 0 && max === 0 ? undefined : { min, max }),
    mode,
    image,
    directory: resolve(dataDir, 'execution', 'leases'),
    ...localDocker(),
    limit: Number(process.env.MIRA_SANDBOX_LIMIT || 6),
  }
  if (mode === 'opensandbox') {
    check(existsSync(controllerBin), '缺少 OpenSandbox 依赖，请运行 npm run sandbox:setup')
    controller(opts, dataDir)
  }
  return new Sandboxes(opts)
}
