import { readdirSync } from 'node:fs'
import { join } from 'node:path'

const projects = {
  web: 'apps/web',
  hono: 'apps/api-hono',
  executor: 'apps/executor',
  contracts: 'packages/contracts',
  skills: 'packages/skills',
  server: 'packages/server',
  gateway: 'apps/gateway',
  portal: 'apps/portal',
  'stock-mcp': 'apps/stock-mcp',
}
const regular = [...Object.keys(projects), 'runner', 'architecture', 'contract', 'loopback']
const groups: Record<string, string[]> = {
  test: regular,
  integration: ['loopback', 'process'],
  isolated: ['isolation', 'process'],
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
  if (
    (file.startsWith('apps/executor/src/runner/') && file.endsWith('.test.ts')) ||
    (file.startsWith('apps/executor/tests/integration/runner/') && file.endsWith('.integration.ts'))
  )
    return 'runner'
  for (const [name, dir] of Object.entries(projects)) {
    if (file.startsWith(dir + '/src/') && file.endsWith('.test.ts')) return name
    if (file.startsWith(dir + '/tests/integration/') && file.endsWith('.integration.ts')) return name
  }
  if (file.startsWith('tests/architecture/') && file.endsWith('.test.ts')) return 'architecture'
  if (!file.endsWith('.integration.ts')) return
  if (file.startsWith('tests/integration/loopback/')) return 'loopback'
  if (file.startsWith('tests/integration/')) return 'process'
  if (file.startsWith('tests/stack/')) return 'stack'
  return ['contract', 'isolation', 'local'].find((name) => file.startsWith('tests/' + name + '/'))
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

// A removed test or missing group cannot silently reduce dual-backend acceptance.
const db03Minimum: Record<string, number> = {
  acceptance: 1,
  independent: 1,
  workbench: 12,
  core: 14,
  budget: 11,
  identity: 5,
  spaces: 4,
  model: 8,
  creation: 3,
  knowledge: 13,
  assets: 7,
  capabilities: 2,
  catalogops: 7,
  matching: 11,
  catalog: 11,
  'matching-evaluation': 6,
  'trial-check': 5,
  release: 26,
  sponsor: 3,
  recipients: 8,
  jobs: 10,
  collab: 10,
  a2a: 3,
  enterprise: 6,
  onboarding: 2,
  'enterprise-cancel': 1,
  'enterprise-model': 3,
  'enterprise-read': 10,
  'enterprise-session': 2,
  staff: 14,
  journey: 1,
  runtime: 7,
  sites: 6,
  intake: 9,
  governance: 20,
  'governance-recovery': 7,
  'harness-resume': 4,
  'node-executor': 10,
  'aliyun-custody': 29,
  retry: 8,
}
const authorizationGroups = [
  'acceptance',
  'independent',
  'identity',
  'spaces',
  'enterprise',
  'onboarding',
  'capabilities',
  'catalogops',
  'matching',
  'trial-check',
  'catalog',
  'enterprise-cancel',
  'enterprise-read',
  'enterprise-session',
  'staff',
  'sponsor',
  'recipients',
  'journey',
  'retry',
]
export function platformSuites(scope: 'platform' | 'authorization') {
  const independent = [
    'apps/api-hono/src/modules/knowledge/products.test.ts',
    'apps/api-hono/src/modules/knowledge/providers/ragflow.test.ts',
  ]
  const standalone = new Set([
    'tests/platform/aliyun-sandbox.test.mjs',
    'tests/platform/evidence.test.mjs',
    'tests/platform/reference-node.test.mjs',
    'tests/platform/storage.test.mjs',
    'tests/platform-ui/library.test.mjs',
  ])
  const paths = new Map<string, string>()
  for (const dir of ['tests/platform', 'tests/platform-ui']) {
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.test.mjs')) continue
      const group =
        file.match(/^db03-(.+)\.test\.mjs$/)?.[1] ??
        file.match(/^(harness-resume|node-executor|aliyun-custody)\.test\.mjs$/)?.[1]
      if (!group) {
        const path = dir + '/' + file
        if (!standalone.delete(path)) throw Error('独立测试未登记 ' + path)
        independent.push(path)
      } else {
        if (!Object.hasOwn(db03Minimum, group) || paths.has(group)) throw Error('对照组未登记或重复 ' + file)
        paths.set(group, dir + '/' + file)
      }
    }
  }
  if (standalone.size) throw Error('缺少独立测试 ' + [...standalone].join(', '))
  const names = scope === 'platform' ? Object.keys(db03Minimum) : authorizationGroups
  const groups = names.map((group) => {
    const path = paths.get(group)
    if (!path) throw Error('缺少对照组 ' + group)
    return { group, path, minimum: db03Minimum[group] }
  })
  return { independent, groups }
}
