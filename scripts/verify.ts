import { spawn } from 'node:child_process'
import { testProcess } from './acceptance.ts'
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { buildManifest, hash, matchesBuild, sourceDigest } from './fingerprint.ts'
import { renderReport, validateReport, type Stage, type Report } from './report.ts'
import { localDocker } from '../server/controller.ts'
import { check } from '../server/core.ts'

// Never load .env, the live database, external model settings or company identities.
// Every test uses throw-away users and data. Model weights and pinned images are reusable.
const scope = process.argv[2] || 'all'
check(['all', 'isolated', 'stack', 'full'].includes(scope), '支持 all、isolated、stack、full')
const fileArg = process.argv.find((s) => s.startsWith('--report='))?.slice(9)
const save = process.argv.includes('--save')
const target =
  fileArg ||
  (save ? resolve('reports', '验收-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json') : undefined)
if (save && !fileArg) mkdirSync('reports', { recursive: true, mode: 0o700 })
const page = target && save ? target.replace(/\.json$/i, '') + '.html' : undefined
if (target) check(!existsSync(target) && (!page || !existsSync(page)), '报告文件已存在，请选择新路径')
const env: NodeJS.ProcessEnv = { ...process.env }
for (const name of Object.keys(env)) {
  if (/^(MIRA_|VITE_|RESPONSES_|PG|REDIS_|OPENAI_|AWS_|LANGFUSE_|OTEL_|VAULT_|BAO_|NODE_OPTIONS$)/.test(name))
    delete env[name]
}
env.MIRA_DOCKER_HOST = localDocker().host
env.MIRA_SANDBOX = 'opensandbox'
env.NODE_DISABLE_COMPILE_CACHE = '1'
if (scope !== 'isolated') {
  const build = mkdtempSync(resolve(tmpdir(), 'mira-web-accept-'))
  env.MIRA_DIST = build
  process.on('exit', () => rmSync(build, { recursive: true, force: true }))
}
const started = new Date()
const sourceSha256 = sourceDigest()
const stages: Stage[] = []
async function run(args: string[], mode?: string, extra: Record<string, string> = {}) {
  if (!mode) {
    const setup = spawn(process.execPath, args, {
      env: { ...env, ...extra },
      stdio: ['ignore', 'inherit', 'inherit'],
    })
    const status = await new Promise<number | null>((resolve, reject) => {
      setup.once('error', reject)
      setup.once('close', resolve)
    })
    if (status !== 0) throw Error('准备阶段失败，请检查模型、Docker 和依赖')
    return
  }
  const { child: proc, done } = testProcess(args, { ...env, ...extra })
  let raw = '',
    tail = '',
    diagnostics = false
  const display = (line: string) => {
    if (/^\s*not ok /.test(line)) diagnostics = true
    if (/^\s*(ok |# Subtest: )/.test(line)) diagnostics = false
    if (diagnostics || /^(ok |# (启动 |准备 |真实 HTTPS |已从 Langfuse ))/.test(line)) console.log(line)
  }
  proc.stdout.setEncoding('utf8')
  proc.stdout.on('data', (data: string) => {
    raw += data
    const lines = (tail + data).split('\n')
    tail = lines.pop()!
    lines.forEach(display)
  })
  const exit = await done
  if (exit === 130) {
    console.error('验收已停止，测试资源已回收，没有生成通过报告。')
    process.exit(130)
  }
  if (tail) display(tail)
  const count = (field: string) => Number(raw.match(new RegExp('^# ' + field + ' ([0-9.]+)', 'm'))?.[1] ?? -1)
  const item = {
    name: mode,
    tests: count('tests'),
    pass: count('pass'),
    fail: count('fail'),
    skipped: count('skipped'),
    cancelled: count('cancelled'),
    todo: count('todo'),
    ms: Math.round(count('duration_ms')),
    cases: Array.from(raw.matchAll(/^[ \t]*ok \d+ - (.+)$/gm), (m) => m[1]),
    evidence: Array.from(raw.matchAll(/^# MIRA-EVIDENCE (\{.+\})$/gm), (m) => JSON.parse(m[1])),
  }
  stages.push(item)
  if (
    exit !== 0 ||
    item.tests < 1 ||
    item.pass !== item.tests ||
    item.cases.length !== item.pass ||
    item.fail ||
    item.skipped ||
    item.cancelled ||
    item.todo
  ) {
    if (!raw.includes('not ok ')) console.error(raw.slice(-2400))
    throw Error(mode + ' 未通过，详见上方输出')
  }
  console.log(mode + ' 通过 ' + item.pass + ' 项，耗时 ' + (item.ms / 1000).toFixed(1) + ' 秒')
}
const files = (path: string, suffix: string) =>
  readdirSync(path)
    .filter((f) => f.endsWith(suffix))
    .sort()
    .map((f) => path + '/' + f)
async function tests(name: string, paths: string[], extra?: Record<string, string>) {
  console.log('\n开始' + name)
  await run(['--test', '--test-concurrency=1', '--test-reporter=tap', ...paths], name, extra)
}
console.log('准备验收环境。只使用临时业务数据，保留已校验的模型、控制器和镜像。')
let uiFiles: Record<string, string> | undefined
if (env.MIRA_DIST) {
  console.log('在独立目录检查类型并构建页面，不更改当前正在使用的工作台。')
  await run(['node_modules/vue-tsc/bin/vue-tsc.js', '--noEmit'])
  await run(['node_modules/vite/bin/vite.js', 'build', '--outDir', env.MIRA_DIST])
  uiFiles = buildManifest(env.MIRA_DIST)
}
await run(['scripts/model.ts'])
if (scope === 'all' || scope === 'isolated') await run(['scripts/model.ts', '--4b'])
if (scope !== 'isolated') {
  check(existsSync(resolve(env.MIRA_DIST || 'dist', 'index.html')), '请先运行 npm run build')
  await run(['scripts/model.ts', '--embedding'])
}
await run(['scripts/sandbox.ts', '--ensure'])
if (scope === 'all') {
  await tests('业务规则和接口', files('tests', '.test.ts'))
  await tests('本机推理', ['tests/local.integration.ts'])
}
if (scope === 'all' || scope === 'isolated') {
  await tests('隔离策略与真实推理', ['tests/local.integration.ts', 'tests/isolation.integration.ts'], {
    MIRA_TEST_SANDBOX: '1',
  })
}
if (scope !== 'isolated') await run(['tests/stack/prepare.ts'])
if (scope === 'full') await tests('完整业务流程', ['tests/stack/full.integration.ts'])
else if (scope !== 'isolated') await tests('外部组件与完整业务流程', files('tests/stack', '.integration.ts'))
check(sourceDigest() === sourceSha256, '验收过程中代码或测试有变动，请重跑以取得同一版本的结果。')
if (env.MIRA_DIST && uiFiles)
  check(matchesBuild(uiFiles, buildManifest(env.MIRA_DIST)), '验收中构建文件有变化，请重新检查。')
const report: Report = {
  sourceSha256,
  scope,
  started: started.toISOString(),
  finished: new Date().toISOString(),
  platform: process.platform + '-' + process.arch,
  node: process.version,
  version: JSON.parse(readFileSync('package.json', 'utf8')).version,
  lockSha256: hash('package-lock.json'),
  uiSha256: uiFiles?.['index.html'],
  uiFiles,
  imagesSha256: hash('deploy/stack/images.json'),
  isolation: JSON.parse(readFileSync('.runtime/worker.json', 'utf8')),
  stages,
  total: stages.reduce((n, s) => n + s.tests, 0),
  passed: stages.reduce((n, s) => n + s.pass, 0),
}
validateReport(report)
if (target) {
  const html = page ? renderReport(report) : undefined
  writeFileSync(target, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  if (page && html) writeFileSync(page, html, { flag: 'wx', mode: 0o600 })
  console.log('报告已保存到 ' + resolve(page || target))
}
console.log(
  '\n验收完成，' +
    report.passed +
    ' / ' +
    report.total +
    ' 项通过。' +
    (scope === 'all' ? '包含同一组本机推理在不同模式下的重复检查。' : ''),
)
