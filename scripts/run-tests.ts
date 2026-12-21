import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { discover, suiteNames, testArgs, testEnvironment } from './test-suites.ts'

const [suite = 'test', filter] = process.argv.slice(2)
const files = discover()
const env = testEnvironment()

async function node(args: string[]) {
  const child = spawn(process.execPath, args, { env, stdio: 'inherit' })
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
  }
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
  for (const signal of signals) process.on(signal, stop)
  const exit = await new Promise<number | null>((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  for (const signal of signals) process.off(signal, stop)
  if (exit !== 0) process.exit(exit || 1)
}

if (suite === 'list') {
  for (const name of filter ? [filter] : suiteNames) {
    const paths = files(name)
    console.log(name + ' (' + paths.length + ')\n' + paths.join('\n'))
  }
} else {
  const paths = files(suite)
  if (suite === 'e2e') {
    const folder = mkdtempSync(join(tmpdir(), 'mira-browser-'))
    process.on('exit', () => rmSync(folder, { recursive: true, force: true }))
    env.MIRA_DIST = join(folder, 'dist')
    env.MIRA_DATA_DIR = join(folder, 'data')
    env.MIRA_SANDBOX = 'text'
    await node([
      'scripts/build.ts',
      '--project',
      'apps/web',
      '--outDir',
      env.MIRA_DIST,
      '--logLevel',
      'error',
    ])
  }
  if (suite === 'local') {
    await node(['scripts/model.ts'])
    await node(['scripts/model.ts', '--4b'])
  }
  if (suite === 'contracts' || suite === 'test') {
    await node(['node_modules/typescript/bin/tsc', '-p', 'packages/contracts/tsconfig.json'])
  }
  if (suite === 'integration') {
    const { localDocker } = await import('@mira/runner/controller')
    const { testProcess } = await import('./acceptance.ts')
    env.MIRA_DOCKER_HOST = localDocker().host
    env.MIRA_SANDBOX = 'opensandbox'
    await node(['scripts/sandbox.ts', '--ensure'])
    const { child, done } = testProcess(testArgs(paths), { ...env, MIRA_TEST_SANDBOX: '1' })
    child.stdout.pipe(process.stdout, { end: false })
    process.exitCode = (await done) ?? 1
  } else await node(testArgs(paths))
}
