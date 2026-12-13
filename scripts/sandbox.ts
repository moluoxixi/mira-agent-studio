import { runtimeVersion } from '../shared/execution.ts'
import { buildWorker } from './worker-image.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync, readFileSync, renameSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { controllerBin, localDocker, makeRunner, runnerReceipt, sandboxFolder } from '../server/controller.ts'
import { dockerEnv } from '../server/sandbox.ts'
import { digest } from '../server/core.ts'

process.umask(0o077)
const source = resolve('deploy/sandbox')
const inputs = [
  'Dockerfile',
  'requirements.txt',
  'cordis.patch.yml',
  'worker.py',
  'engines.py',
  'controller.py',
  'controller.toml',
  'controller-lock.txt',
]
const revision = digest(
  JSON.stringify([
    runtimeVersion,
    digest(readFileSync(resolve('scripts/worker-image.ts'), 'utf8')),
    ...inputs.map((f) => digest(readFileSync(resolve(source, f), 'utf8'))),
  ]),
)
const mode = process.env.MIRA_SANDBOX || 'opensandbox'
if (mode === 'text') {
  console.log('已显式选择本机文字模式。')
  process.exit(0)
}
const { host, config } = localDocker()
const env = dockerEnv(host, config)
const extraDirs = [
  '/Applications/Docker.app/Contents/Resources/cli-plugins',
  '/usr/local/lib/docker/cli-plugins',
  '/usr/libexec/docker/cli-plugins',
].filter((p) => existsSync(p))
writeFileSync(resolve(config, 'config.json'), JSON.stringify({ cliPluginsExtraDirs: extraDirs }), {
  mode: 0o600,
})
const docker = (args: string[]) =>
  execFileSync('docker', args, {
    env,
    encoding: 'utf8',
    timeout: 12000,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
try {
  docker(['version', '--format', '{{.Server.Version}}'])
} catch {
  if (process.platform !== 'darwin') throw new Error('请先启动本机 Docker 服务')
  console.log('等待 Docker Desktop 启动…')
  execFileSync('docker', ['desktop', 'start', '--timeout', '120'], { stdio: 'inherit' })
  docker(['version', '--format', '{{.Server.Version}}'])
}
if (process.argv.includes('--ensure') && existsSync(runnerReceipt)) {
  const info = JSON.parse(readFileSync(runnerReceipt, 'utf8'))
  if (info.revision === revision && (mode !== 'opensandbox' || existsSync(controllerBin))) {
    try {
      if (docker(['image', 'inspect', info.image, '--format', '{{.Id}}']) === info.image) process.exit(0)
    } catch {}
  }
}
if (mode === 'opensandbox') {
  console.log('准备 OpenSandbox 1.3.0 隔离控制器…')
  if (!existsSync(controllerBin))
    execFileSync('uv', ['venv', '--python', '3.12', resolve(sandboxFolder, 'opensandbox')], {
      stdio: 'inherit',
    })
  execFileSync(
    'uv',
    [
      'pip',
      'sync',
      '--python',
      controllerBin,
      '--require-hashes',
      '--only-binary',
      ':all:',
      resolve(source, 'controller-lock.txt'),
    ],
    { stdio: 'inherit' },
  )
}
const tag = 'mira/agent-web:0.4.0'
console.log('构建只读 DSH 与 Codex 工作镜像…')
await buildWorker(
  source,
  ['requirements.txt', 'Dockerfile', 'cordis.patch.yml', 'worker.py', 'engines.py'],
  tag,
  env,
)
const image = docker(['image', 'inspect', tag, '--format', '{{.Id}}'])
const temp = mkdtempSync(resolve(tmpdir(), 'mira-verify-'))
const sandbox = makeRunner(temp, mode, image)!
try {
  await sandbox.probe()
  await sandbox.probe('codex')
  mkdirSync(sandboxFolder, { recursive: true })
  writeFileSync(runnerReceipt + '.next', JSON.stringify({ image, revision }) + '\n', { mode: 0o600 })
  renameSync(runnerReceipt + '.next', runnerReceipt)
  console.log('隔离环境自检通过，已固定工作镜像 ' + image.slice(0, 19) + '。')
} finally {
  await sandbox.shutdown()
  rmSync(temp, { recursive: true, force: true })
}
