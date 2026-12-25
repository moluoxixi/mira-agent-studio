import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const projects = {
  web: 'apps/web',
  api: 'apps/api',
  hono: 'apps/api-hono',
  executor: 'apps/executor',
  contracts: 'packages/contracts',
  domain: 'packages/domain',
  runner: 'packages/runner',
}
const regular = [...Object.keys(projects), 'architecture', 'contract', 'loopback']
const groups: Record<string, string[]> = {
  test: regular,
  integration: ['loopback', 'process'],
  isolated: ['local', 'isolation', 'process'],
}
export const suiteNames = [...regular, 'test', 'integration', 'local', 'isolated', 'stack']
export const acceptanceSuites: Record<string, string[]> = {
  all: ['test', 'local', 'isolated', 'stack'],
  isolated: ['isolated'],
  stack: ['stack'],
}
const ignored = new Set([
  'node_modules',
  'dist',
  'coverage',
  'reports',
  'fixtures',
  'mocks',
  'helpers',
  '__pycache__',
])

// Each file has exactly one owner. Commands and verification stages can intentionally overlap.
function owner(file: string): string | undefined {
  for (const [name, dir] of Object.entries(projects)) {
    if (file.startsWith(dir + '/src/') && file.endsWith('.test.ts')) return name
    if (file.startsWith(dir + '/tests/integration/') && file.endsWith('.integration.ts')) return name
  }
  if (file.startsWith('tests/architecture/') && file.endsWith('.test.ts')) return 'architecture'
  if (!file.endsWith('.integration.ts')) return
  if (file.startsWith('tests/integration/loopback/')) return 'loopback'
  if (file.startsWith('tests/integration/')) return 'process'
  if (file.startsWith('tests/stack/')) return 'stack'
  for (const name of ['contract', 'isolation', 'local']) {
    if (file.startsWith('tests/' + name + '/')) return name
  }
}

export function discover(root = process.cwd()) {
  const tests = new Map<string, string[]>()
  function visit(dir: string) {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      if (entry.name.startsWith('.') || ignored.has(entry.name)) continue
      const file = dir + '/' + entry.name
      if (entry.isDirectory()) visit(file)
      if (!entry.isFile() || !/\.(?:test|integration|e2e)\.ts$/.test(entry.name)) continue
      const name = owner(file)
      if (!name) throw Error('用例未归入任何套件，请核对路径和后缀 ' + file)
      if (!tests.has(name)) tests.set(name, [])
      tests.get(name)!.push(file)
    }
  }
  for (const dir of ['apps', 'packages', 'tests']) visit(dir)
  return (suite: string) => {
    const paths = (Object.hasOwn(groups, suite) ? groups[suite] : [suite]).flatMap((name) => {
      const files = tests.get(name)
      if (!files?.length) throw Error('测试套件为空或未注册 ' + name)
      return files
    })
    if (new Set(paths).size !== paths.length) throw Error('测试文件重复 ' + suite)
    return paths.sort()
  }
}

export function testArgs(paths: string[]) {
  if (!paths.length) throw Error('没有可执行的测试')
  return ['--test', '--test-concurrency=1', '--test-reporter=tap', ...paths]
}

export function testEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env }
  for (const name of Object.keys(env)) {
    if (
      /^(MIRA_|VITE_|RESPONSES_|PG|REDIS_|OPENAI_|AWS_|LANGFUSE_|OTEL_|VAULT_|BAO_|NODE_OPTIONS$)/.test(name)
    )
      delete env[name]
  }
  env.NODE_DISABLE_COMPILE_CACHE = '1'
  return env
}
