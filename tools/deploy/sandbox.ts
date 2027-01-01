import { runtimeVersion } from '@mira/executor/runner/execution'
import { publishWorker } from './worker-pins.ts'
import { buildWorker } from './worker-image.ts'
import { execFileSync } from 'node:child_process'
import { existsSync, writeFileSync, readFileSync, mkdtempSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { tmpdir } from 'node:os'
import {
  controllerBin,
  localDocker,
  makeRunner,
  runnerReceipt,
  sandboxFolder,
} from '@mira/executor/runner/controller'
import { dockerEnv } from '@mira/executor/runner/sandbox'
import { digest, uid } from '@mira/server/guards'

process.umask(0o077)
const source = resolve('apps/executor/sandbox')
const inputs = [
  'Dockerfile',
  'requirements.txt',
  'cordis.patch.yml',
  'worker.py',
  'engines.py',
  'example_engine.py',
  'controller.py',
  'controller.toml',
  'controller-lock.txt',
]
const revision = digest(
  JSON.stringify([
    runtimeVersion,
    digest(readFileSync(resolve('tools/deploy/worker-image.ts'), 'utf8')),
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
// Test a unique candidate. A failed probe must not replace the installed version.
const candidate = 'mira/agent-web:candidate-' + uid()
const temp = mkdtempSync(resolve(tmpdir(), 'mira-verify-'))
let image = ''
try {
  console.log('构建只读 DSH 与 Codex 工作镜像…')
  await buildWorker(
    source,
    ['requirements.txt', 'Dockerfile', 'cordis.patch.yml', 'worker.py', 'engines.py', 'example_engine.py'],
    candidate,
    env,
  )
  image = docker(['image', 'inspect', candidate, '--format', '{{.Id}}'])
  const sandbox = makeRunner(temp, mode, image)!
  try {
    await sandbox.probe()
    await sandbox.probe('codex')
  } finally {
    await sandbox.shutdown()
  }
  publishWorker(runnerReceipt, { image, revision }, docker)
  console.log('隔离环境自检通过，已固定工作镜像 ' + image.slice(0, 19) + '。')
} finally {
  rmSync(temp, { recursive: true, force: true })
  if (image) {
    try {
      if (docker(['image', 'inspect', candidate, '--format', '{{.Id}}']) === image)
        docker(['image', 'rm', candidate])
    } catch {
      console.warn('请在核对使用情况后清理候选镜像标签 ' + candidate)
    }
  }
}
