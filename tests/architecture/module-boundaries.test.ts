import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, posix, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { borrowsStore } from '../../tools/verify/check-data-access.ts'
import { parse, type SFCDescriptor } from 'vue/compiler-sfc'

const root = fileURLToPath(new URL('../../', import.meta.url))
const web = 'apps/web/src/'
const honoApi = 'apps/api-hono/src/'
const workspaces = new Map<string, string>()
const manifest = (dir: string) => JSON.parse(readFileSync(resolve(root, dir, 'package.json'), 'utf8'))
for (const folder of ['apps', 'packages']) {
  for (const entry of readdirSync(resolve(root, folder), { withFileTypes: true })) {
    if (entry.isDirectory() && existsSync(resolve(root, folder, entry.name, 'package.json'))) {
      const project = folder + '/' + entry.name
      workspaces.set(manifest(project).name, project)
    }
  }
}

function sources(dir: string): string[] {
  return readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((entry) => {
    if (['dist', 'node_modules', 'reports', 'coverage'].includes(entry.name) || entry.name.startsWith('.'))
      return []
    const file = posix.join(dir, entry.name)
    if (entry.isDirectory()) return sources(file)
    return entry.isFile() && /\.(?:[cm]?[jt]s|vue)$/.test(entry.name) ? [file] : []
  })
}

const project = (file: string) => file.match(/^(?:apps|packages)\/[^/]+/)?.[0]
const isCase = (file: string) => /\.(test|integration|e2e)(?:\.[cm]?[tj]s)?$/.test(file)
const testing = (file: string) => /(^|\/)tests\//.test(file) || isCase(file)
const nest = /^(?:@nestjs\/|@fastify\/|fastify(?:\/|$))/
const hono = /^(?:hono(?:\/|$)|@hono\/)/
const framework = (target: string) => nest.test(target) || hono.test(target)
const vue = /^(?:vue(?:\/|$)|@vue\/)/
const moduleOf = (file: string) => file.match(/^apps\/api-hono\/src\/modules\/([^/]+)\//)?.[1]
const adapter = (file: string) =>
  file.startsWith(honoApi + 'bootstrap/') || file.startsWith(honoApi + 'http/')

function targetOf(file: string, id: string) {
  const specifier = id.split('?')[0]
  if (specifier.startsWith('.')) return posix.normalize(posix.join(dirname(file), specifier))
  const name = specifier.split('/').slice(0, 2).join('/')
  const dir = workspaces.get(name)
  return dir ? dir + '/src' + specifier.slice(name.length) : specifier
}

// One syntax tree covers value imports, types, re-exports and literal lazy loads.
function imports(source: string) {
  const names: string[] = []
  function add(node?: ts.Node) {
    if (node && ts.isStringLiteralLike(node)) names.push(node.text)
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier)
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal)
    else if (ts.isExternalModuleReference(node)) add(node.expression)
    else if (ts.isCallExpression(node)) {
      const target = node.expression
      if (
        target.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(target) && target.text === 'require') ||
        (ts.isPropertyAccessExpression(target) &&
          ts.isMetaProperty(target.expression) &&
          target.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
          target.name.text === 'resolve')
      )
        add(node.arguments[0])
    }
    ts.forEachChild(node, visit)
  }
  visit(ts.createSourceFile('module.ts', source, ts.ScriptTarget.Latest))
  return names
}

const modules = new Map<string, Set<string>>()
const edges: { file: string; target: string; specifier: string }[] = []
const components = new Map<string, SFCDescriptor>()
const wildcards: string[] = []
for (const file of ['apps', 'packages', 'tools', 'tests'].flatMap(sources)) {
  let source = readFileSync(resolve(root, file), 'utf8')
  if (file.endsWith('.vue')) {
    const { descriptor, errors } = parse(source, { filename: file })
    assert.deepEqual(errors, [], file)
    components.set(file, descriptor)
    source = [descriptor.script?.content, descriptor.scriptSetup?.content].join('\n')
  }
  if (/\/(?:ui|public)\.ts$/.test(file) && /\bexport\s+\*/.test(source)) wildcards.push(file)
  const targets = new Set<string>()
  if (!testing(file) && !file.endsWith('.d.ts')) modules.set(file, targets)
  for (const specifier of imports(source)) {
    const target = targetOf(file, specifier)
    edges.push({ file, specifier, target })
    targets.add(target)
  }
}
const runtime = edges.filter(({ file }) => !testing(file))
// Resolve re-export chains, including a module-local alias behind a public facade.
test('Hono 公开入口不能通过内部文件和别名间接导出仓储', () => {
  const entries = [...modules.keys()].filter((file) => moduleOf(file) && file.endsWith('/public.ts'))
  const base = resolve(root, honoApi, 'modules/jobs')
  const proxy = resolve(base, 'proxy.fixture.ts')
  const entry = resolve(base, 'entry.fixture.ts')
  const fixture = new Map([
    [proxy, "export { JobsStore as Alias } from './store.generated.ts'"],
    [entry, "export { Alias as Leaked } from './proxy.fixture.ts'; export const good = 1"],
  ])
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true,
    noLib: true,
    types: [],
  }
  const host = ts.createCompilerHost(options)
  const { fileExists, readFile } = host
  host.fileExists = (file) => fixture.has(file) || fileExists(file)
  host.readFile = (file) => fixture.get(file) ?? readFile(file)
  const program = ts.createProgram([entry, ...entries.map((file) => resolve(root, file))], options, host)
  const checker = program.getTypeChecker()
  function leaked(file: string) {
    const source = program.getSourceFile(file)
    assert.ok(source, file)
    const api = checker.getSymbolAtLocation(source)
    assert.ok(api, file)
    return checker
      .getExportsOfModule(api)
      .filter((value) => {
        const symbol = value.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(value) : value
        const type = checker.getTypeOfSymbolAtLocation(symbol, source)
        return [symbol, type.getSymbol()].some((item) =>
          item?.declarations?.some((node) => node.getSourceFile().fileName.endsWith('/store.generated.ts')),
        )
      })
      .map((value) => value.name)
  }
  assert.deepEqual(leaked(entry), ['Leaked'])
  for (const file of entries) assert.deepEqual(leaked(resolve(root, file)), [], file)
})

test('Hono 私有仓储仅供所属模块内部使用，公开入口不依赖生成文件', () => {
  const base = honoApi + 'modules/'
  const service = base + 'jobs/records.ts'
  assert.equal(existsSync(resolve(root, base + 'core/repositories.ts')), false)
  for (const file of modules.keys()) {
    if (!file.startsWith(honoApi)) continue
    const code = readFileSync(resolve(root, file), 'utf8')
    assert.doesNotMatch(code, /\b(?:class|type|interface)\s+Db03\w*/, file)
    if (!moduleOf(file) || file.endsWith('/store.generated.ts')) continue
    const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest)
    for (const node of source.statements) {
      if (!ts.isClassDeclaration(node)) continue
      for (const field of node.members) {
        if (!ts.isPropertyDeclaration(field)) continue
        const type = field.type ?? field.initializer
        if (type && /^(?:new )?\w+Store\b/.test(type.getText(source)))
          assert.ok(ts.isPrivateIdentifier(field.name), file + ' ' + field.name.getText(source))
      }
    }
  }
  assert.equal(borrowsStore(service, targetOf(service, './store.generated.ts')), false)
  for (const code of [
    "import { ModelStore as Borrowed } from '../model/store.generated.ts'",
    "import type { Cost } from '../budget/store.generated.js'",
    "const stolen = import('../content/store.generated.ts')",
    "const hidden = require('../access/store.generated')",
  ]) {
    assert.ok(
      imports(code).some((id) => borrowsStore(service, targetOf(service, id))),
      code,
    )
  }
  const entry = base + 'jobs/public.ts'
  for (const code of [
    "export { JobsStore as History } from './store.generated.ts'",
    "import { JobsStore as H } from './store.generated.ts'; export { H }",
  ])
    assert.ok(
      imports(code).some((id) => borrowsStore(entry, targetOf(entry, id))),
      code,
    )
  assert.deepEqual(
    edges.filter(({ file, target }) => borrowsStore(file, target)),
    [],
  )
})

function assertAcyclic(graph: Map<string, Set<string>>) {
  const done = new Set<string>()
  const visiting = new Set<string>()
  const cycles: string[] = []
  function visit(file: string) {
    if (done.has(file)) return
    if (visiting.has(file)) {
      const path = [...visiting]
      cycles.push([...path.slice(path.indexOf(file)), file].join(' → '))
      return
    }
    visiting.add(file)
    for (const name of graph.get(file) ?? []) {
      const to = [name, name + '.ts', name + '.vue', name + '/index.ts'].find((candidate) =>
        graph.has(candidate),
      )
      if (to) visit(to)
    }
    visiting.delete(file)
    done.add(file)
  }
  for (const file of graph.keys()) visit(file)
  assert.deepEqual(cycles, [])
}

test('依赖图覆盖类型、值转导、延迟加载和字面量 require', () => {
  const source = [
    "import type { A } from './a.ts'",
    "export type { B } from './b.ts'",
    "import { type C } from './c.ts'",
    "export { type D, x } from './d.ts'",
    "import('./e.ts')",
    "import './f.ts'",
    "require('./g.ts')",
    "type H = import('./h.ts').H",
    "export * as tools from './i.ts'",
    "require?.('./j.ts')",
    "require<K>('./k.ts')",
    "import.meta.resolve('./l.ts')",
    "import m = require('./m.ts')",
    "/* import './unused.ts' */",
    'const example = "require(\'./unused.ts\')"',
  ].join(';')
  assert.deepEqual(
    imports(source),
    Array.from('abcdefghijklm', (name) => './' + name + '.ts'),
  )
})

test('所有生产模块连同类型依赖保持单向', () => {
  assertAcyclic(modules)
})

// Count applications, not tests, build tools or intermediate packages.
function consumers(graph: Map<string, Set<string>>) {
  const owners = new Map<string, Set<string>>()
  for (const file of graph.keys()) {
    if (file.startsWith('packages/') && file.includes('/src/')) owners.set(file, new Set())
  }
  for (const dir of workspaces.values()) {
    if (!dir.startsWith('apps/')) continue
    const seen = new Set([...graph.keys()].filter((file) => file.startsWith(dir + '/src/')))
    for (const file of seen) {
      owners.get(file)?.add(dir)
      for (const ref of graph.get(file) ?? []) {
        const target = [ref, ref + '.ts', ref + '/index.ts'].find((key) => owners.has(key))
        if (target) seen.add(target)
      }
    }
  }
  return owners
}

test('共享包只保留至少两个应用使用的源码，含类型与间接引用', () => {
  const fixture = new Map([
    ['apps/web/src/client.ts', new Set(['packages/contracts/src/request'])],
    ['apps/api-hono/src/service.ts', new Set(['packages/contracts/src/detail'])],
    ['packages/contracts/src/request.ts', new Set(['packages/contracts/src/detail.ts'])],
    ['packages/contracts/src/detail.ts', new Set<string>()],
    ['tools/verify/example.ts', new Set(['packages/contracts/src/request'])],
  ])
  const usage = consumers(fixture)
  assert.deepEqual(usage.get('packages/contracts/src/request.ts'), new Set(['apps/web']))
  assert.deepEqual(usage.get('packages/contracts/src/detail.ts'), new Set(['apps/web', 'apps/api-hono']))
  assert.deepEqual(
    [...consumers(modules)].filter(([, apps]) => apps.size < 2).map(([file, apps]) => [file, ...apps]),
    [],
  )
})

test('共享协议独立于界面、服务和运行环境，前后端不跨目录引用', () => {
  assert.deepEqual(
    runtime.filter(({ file, target, specifier }) => {
      const from = project(file),
        to = project(target)
      if (!from) return false
      if (to && from !== to && (to.startsWith('apps/') || !specifier.startsWith('@mira/'))) return true
      if (target.startsWith('tools/') || target.startsWith('../')) return true
      if (from === 'packages/contracts') return !target.startsWith('packages/contracts/src/')
      if (from.startsWith('packages/') && (vue.test(target) || framework(target))) return true
      if (from === 'apps/web' || from === 'packages/skills')
        return isBuiltin(target) || framework(target) || target.startsWith('packages/server/')
      return vue.test(target)
    }),
    [],
  )
})

test('HTTP 框架留在适配层，任务、执行与数字员工通过各自的公开入口调用', () => {
  assert.deepEqual(wildcards, [])
  assert.deepEqual(
    runtime.filter(({ file, target }) => {
      if (!file.startsWith(honoApi) && !file.startsWith('tools/')) return false
      if (framework(target)) return !adapter(file) || !hono.test(target)
      if (target.startsWith(honoApi + 'bootstrap/')) return !file.startsWith(honoApi + 'bootstrap/')
      if (target.startsWith(honoApi + 'http/')) return !adapter(file)
      if (!moduleOf(target) || moduleOf(file) === moduleOf(target)) return false
      return !/^apps\/api-hono\/src\/modules\/[^/]+\/public\.ts$/.test(target)
    }),
    [],
  )
})

test('Hono 领域依赖无环，类型导入和公开入口同样计入', () => {
  const graph = new Map<string, Set<string>>()
  for (const { file, target } of runtime) {
    const from = moduleOf(file)
    const to = moduleOf(target)
    if (!from || !to || from === to) continue
    const deps = graph.get(from) ?? new Set<string>()
    deps.add(to)
    graph.set(from, deps)
  }
  assertAcyclic(graph)
})

test('Vue 组件使用 TypeScript，模板不注入 HTML，列表和条件分开处理', () => {
  for (const [file, component] of components) {
    for (const script of [component.script, component.scriptSetup]) {
      if (script) assert.equal(script.lang, 'ts', file)
    }
    const nodes = [...(component.template?.ast?.children ?? [])]
    for (const node of nodes) {
      if (!('props' in node)) continue
      nodes.push(...node.children)
      const directives = node.props.map((prop) => ('rawName' in prop ? prop.rawName : undefined))
      const at = file + ':' + node.loc.start.line
      assert.ok(!directives.includes('v-html'), at + ' 禁止 v-html')
      assert.ok(
        !directives.includes('v-if') || !directives.includes('v-for'),
        at + ' 同一元素混用 v-if 和 v-for',
      )
    }
  }
})

function crossesWebBoundary(file: string, target: string) {
  const owner = (path: string) => path.match(/^modules\/[^/]+\/[^/]+\//)?.[0]
  const from = owner(file)
  const to = owner(target)
  const shell = file === 'App.vue' || file === 'main.ts' || file.startsWith('layouts/')
  if (target === 'App.vue' || target === 'main.ts' || target.startsWith('layouts/')) return !shell
  if (!to) return false
  const path = target.slice(to.length)
  if (from !== to) return !(shell || from) || !/^(?:public|ui)(?:\.ts)?$/.test(path)
  if (/^(?:pages\/[^/]+\/)?index\.vue$/.test(path)) return file !== to + 'route.ts'
  const page = path.match(/^pages\/[^/]+\//)?.[0]
  return !!page && !file.startsWith(to + page)
}

test('工作台跨模块只走公开入口，子页私有实现不被外部引用', () => {
  const agent = 'modules/workbench/agent/'
  const editor = agent + 'pages/db03/'
  const component = editor + 'components/DraftEditor/index.vue'
  assert.equal(crossesWebBoundary(editor + 'index.vue', component), false)
  assert.equal(crossesWebBoundary(agent + 'index.vue', component), true)
  assert.equal(crossesWebBoundary(agent + 'pages/use/index.vue', component), true)
  assert.equal(crossesWebBoundary(agent + 'route.ts', editor + 'index.vue'), false)
  assert.equal(crossesWebBoundary(component, editor + 'index.vue'), true)
  assert.equal(crossesWebBoundary('modules/resources/agent/index.vue', agent + 'client'), true)
  assert.equal(crossesWebBoundary('modules/resources/agent/index.vue', agent + 'ui'), false)
  assert.equal(crossesWebBoundary('composables/useOperation.ts', agent + 'public'), true)

  assert.deepEqual(
    runtime.filter(
      ({ file, target }) =>
        file.startsWith(web) &&
        target.startsWith(web) &&
        crossesWebBoundary(file.slice(web.length), target.slice(web.length)),
    ),
    [],
  )
})

test('工作台生产源码只能从主入口和正式模块路由到达，不引用旧会话或旧请求', () => {
  const files = new Set(sources(web).filter((file) => !testing(file)))
  const graph = new Map<string, string[]>()
  for (const { file, target } of runtime) {
    if (!files.has(file) || !target.startsWith(web)) continue
    const resolved = [target, target + '.ts', target + '.vue'].find((p) => files.has(p))
    if (resolved) graph.set(file, [...(graph.get(file) ?? []), resolved])
  }
  const reachable = new Set([web + 'main.ts'])
  for (const file of files) {
    const source = readFileSync(resolve(root, file), 'utf8')
    if (file.endsWith('/route.ts')) {
      assert.match(source, /export const platform\b/, file)
      assert.doesNotMatch(source, /export default\b/, file)
      reachable.add(file)
    }
    assert.doesNotMatch(
      source,
      /\b(?:useWorkspace|useSession|miraTeam|routeTeam)\b|X-Mira-Team|utils\/request\/(?:session|enterprise)\b/,
      file,
    )
    assert.doesNotMatch(source, /['"` ]\/api\/(?!v1\/|(?:action|run|jobs|oidc|logout)\b)/, file)
  }
  for (const file of reachable) for (const target of graph.get(file) ?? []) reachable.add(target)
  assert.deepEqual(
    [...files].filter((file) => !reachable.has(file)),
    [],
  )
})

test('工作台按入口、布局、模块和公共目录放置文件', () => {
  const registered = new Set(
    runtime
      .filter(({ file }) => /^apps\/web\/src\/modules\/[^/]+\/[^/]+\/route\.ts$/.test(file))
      .map(({ target }) => target),
  )
  for (const file of sources(web)) {
    const path = file.slice(web.length)
    assert.match(
      path,
      /^(?:App\.vue$|main\.ts$|modules\/[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*\/|(?:layouts|components|composables|utils|router|permissions|types|constants)\/)/,
      file,
    )
    if (/^modules\/[^/]+\/[^/]+\/(?:pages\/[^/]+\/)?index\.vue$/.test(path))
      assert.ok(registered.has(file), file + ' 缺少模块路由')
    if (file.endsWith('.vue') && path.includes('components/'))
      assert.match(path, /components\/[A-Z]\w*\/index\.vue$/, file)
  }
})

function checkControls(file: string, component: SFCDescriptor) {
  const template = component.template
  if (!template) return
  assert.ok(template.ast, file)
  const nodes = [...template.ast.children]
  for (const node of nodes) {
    if (!('tag' in node)) continue
    nodes.push(...node.children)
    const tag = node.tag.replaceAll('-', '').toLowerCase()
    const location = file + ':' + node.loc.start.line + ' <' + node.tag + '>'
    if (tag === 'input' && file === web + 'components/FilePicker/index.vue') {
      assert.ok(
        node.props.some((p) => p.name === 'type' && 'value' in p && p.value?.content === 'file'),
        location,
      )
    } else {
      assert.doesNotMatch(tag, /^(button|input|select|option|textarea|table|progress)$/, location)
    }
    if (tag === 'nbutton' || tag === 'nselect') {
      const owner = tag === 'nbutton' ? 'BaseButton' : 'BaseSelect'
      assert.equal(file, web + 'components/' + owner + '/index.vue', location)
    } else {
      for (const prop of node.props)
        assert.doesNotMatch(prop.loc.source, /^(?:v-bind:|:)?disabled\b/, location)
    }
  }
  assert.doesNotMatch(template.content, /<span\s+[^>]*:title="[^"]+"\s*>\s*<Btn\b/, file)
}

test('工作台常规控件共用 Naive UI，禁用状态必须经过带提示的公共组件', () => {
  for (const [file, component] of components) if (file.startsWith(web)) checkControls(file, component)
  for (const tag of [
    'button',
    'select',
    'table',
    'input',
    'NButton',
    'n-select',
    'NInput :disabled="busy"',
    'Btn disabled',
  ]) {
    const { descriptor } = parse('<template><' + tag + ' /></template>')
    assert.throws(() => checkControls(web + 'App.vue', descriptor))
  }
})

test('生产代码不引入测试，测试工具按归属共享，测试不从其他用例取工具', () => {
  assert.deepEqual(
    edges.filter(({ file, target }) => {
      if (isCase(target)) return true
      if (!testing(file)) return testing(target)
      if (project(file) && project(target) && project(file) !== project(target))
        return target.startsWith('apps/') || testing(target)
      if (file.startsWith('tests/') && target.startsWith('apps/') && testing(target)) return true
      return false
    }),
    [],
  )
})

test('工作区独立声明运行依赖，应用与包共用根锁文件', () => {
  assert.deepEqual(manifest('').workspaces, ['apps/*', 'packages/*'])
  for (const dir of ['scripts', 'platform', 'services', 'deploy', 'task', 'issue', 'examples']) {
    assert.equal(existsSync(resolve(root, dir)), false, dir)
  }
  const locked = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8')).packages
  assert.deepEqual([...workspaces.keys()].sort(), [
    '@mira/api-hono',
    '@mira/contracts',
    '@mira/executor',
    '@mira/gateway',
    '@mira/identity',
    '@mira/portal',
    '@mira/server',
    '@mira/skills',
    '@mira/stock-mcp',
    '@mira/web',
  ])
  for (const [name, dir] of workspaces) {
    const pkg = manifest(dir)
    assert.equal(locked['node_modules/' + name]?.resolved, dir)
    if (dir.startsWith('apps/')) assert.ok(pkg.scripts.start || pkg.scripts.dev, name)
    const declared = Object.keys(pkg.dependencies ?? {}).filter((dep) => dep.startsWith('@mira/'))
    for (const dep of declared) {
      const source = workspaces.get(dep)
      assert.ok(source?.startsWith('packages/'), name + ' → ' + dep)
      assert.ok(
        runtime.some(({ file, target }) => project(file) === dir && project(target) === source),
        name + ' → ' + dep,
      )
    }
    assert.equal(existsSync(resolve(root, dir, 'package-lock.json')), false, dir)
    for (const script of ['typecheck', 'build', 'test']) assert.ok(pkg.scripts[script], dir + ' ' + script)
    assert.deepEqual(locked[dir].dependencies, pkg.dependencies, dir)
    assert.deepEqual(locked[dir].devDependencies, pkg.devDependencies, dir)
    assert.deepEqual(
      edges.filter(({ file, specifier }) => {
        if (project(file) !== dir || specifier.startsWith('.') || isBuiltin(specifier)) return false
        const dependency = specifier
          .split('/')
          .slice(0, specifier.startsWith('@') ? 2 : 1)
          .join('/')
        return (
          dependency !== name &&
          !pkg.dependencies?.[dependency] &&
          !((testing(file) || !file.startsWith(dir + '/src/')) && pkg.devDependencies?.[dependency])
        )
      }),
      [],
    )
  }
  for (const dir of ['', ...workspaces.values()]) {
    const pkg = manifest(dir)
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })
    assert.deepEqual(
      deps.filter((key) => nest.test(key) || (dir !== 'apps/api-hono' && hono.test(key))),
      [],
      dir,
    )
  }
})
