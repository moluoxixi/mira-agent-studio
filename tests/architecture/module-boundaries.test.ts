import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { dirname, posix, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { parse } from 'vue/compiler-sfc'

const root = fileURLToPath(new URL('../../', import.meta.url))
const web = 'apps/web/src/'
const api = 'apps/api/src/'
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
    const file = dir + '/' + entry.name
    if (entry.isDirectory()) return sources(file)
    return entry.isFile() && /\.(?:[cm]?[jt]s|vue)$/.test(entry.name) ? [file] : []
  })
}

const project = (file: string) => file.match(/^(?:apps|packages)\/[^/]+/)?.[0]
const isCase = (file: string) => /\.(test|integration|e2e)(?:\.[cm]?[tj]s)?$/.test(file)
const testing = (file: string) => /(^|\/)tests\//.test(file) || isCase(file)
const framework = /^(?:@nestjs\/|@fastify\/|fastify(?:\/|$)|hono(?:\/|$)|@hono\/)/
const vue = /^(?:vue(?:\/|$)|@vue\/)/
const moduleOf = (file: string) => file.match(/^apps\/api\/src\/modules\/([^/]+)\//)?.[1]
const featureOf = (file: string) => file.match(/^apps\/web\/src\/features\/([^/]+)\//)?.[1]
const adapter = (file: string) =>
  /^apps\/api\/src\/(?:bootstrap|http|protocols)\//.test(file) || /\.(?:controller|module)\.ts$/.test(file)

function targetOf(file: string, id: string) {
  const specifier = id.split('?')[0]
  if (specifier.startsWith('.')) return posix.normalize(posix.join(dirname(file), specifier))
  const name = specifier.split('/').slice(0, 2).join('/')
  const dir = workspaces.get(name)
  return dir ? dir + '/src' + specifier.slice(name.length) : specifier
}

const edges: { file: string; target: string; specifier: string }[] = []
const templates = new Map<string, string>()
const wildcards: string[] = []
for (const file of ['apps', 'packages', 'scripts', 'tests'].flatMap(sources)) {
  let source = readFileSync(resolve(root, file), 'utf8')
  if (file.endsWith('.vue')) {
    const { descriptor, errors } = parse(source, { filename: file })
    assert.deepEqual(errors, [], file)
    templates.set(file, descriptor.template?.content || '')
    source = [descriptor.script?.content, descriptor.scriptSetup?.content].join('\n')
  }
  if (/\/(?:ui|public)\.ts$/.test(file) && /\bexport\s+\*/.test(source)) wildcards.push(file)
  // Include resources served directly from an installed dependency (e.g. PDF CMaps).
  for (const [, specifier] of source.matchAll(/\bimport\.meta\.resolve\(\s*['"]([^'"]+)['"]\s*\)/g)) {
    edges.push({ file, specifier, target: targetOf(file, specifier) })
  }
  // Include re-exports, import types, lazy routes and literal require() calls.
  for (const { fileName: specifier } of ts.preProcessFile(source, true, true).importedFiles) {
    edges.push({ file, specifier, target: targetOf(file, specifier) })
  }
}
const runtime = edges.filter(({ file }) => !testing(file))
test('共享协议独立于界面、服务和运行环境，前后端不跨目录引用', () => {
  assert.deepEqual(
    runtime.filter(({ file, target, specifier }) => {
      const from = project(file),
        to = project(target)
      if (!from) return false
      if (to && from !== to && (to.startsWith('apps/') || !specifier.startsWith('@mira/'))) return true
      if (target.startsWith('scripts/') || target.startsWith('../')) return true
      if (from === 'packages/contracts') return !target.startsWith('packages/contracts/src/')
      if (from.startsWith('packages/') && (vue.test(target) || framework.test(target))) return true
      if (from === 'apps/web' || from === 'packages/domain')
        return isBuiltin(target) || framework.test(target) || target.startsWith('packages/runner/')
      return vue.test(target)
    }),
    [],
  )
})

test('HTTP 框架留在适配层，任务、执行与数字员工通过各自的公开入口调用', () => {
  assert.deepEqual(wildcards, [])
  assert.deepEqual(
    runtime.filter(({ file, target }) => {
      if (!file.startsWith(api) && !file.startsWith('scripts/')) return false
      if (
        framework.test(target) ||
        target.startsWith(api + 'http/') ||
        (target.startsWith(api + 'protocols/') && target !== api + 'protocols/public.ts')
      )
        return !adapter(file)
      if (
        file.startsWith(api + 'domain/') &&
        (moduleOf(target) || target.startsWith(api + 'infrastructure/'))
      )
        return true
      if (!moduleOf(target) || moduleOf(file) === moduleOf(target)) return false
      if (adapter(file) && target.endsWith('.module.ts')) return false
      return !/^apps\/api\/src\/modules\/[^/]+\/public\.ts$/.test(target)
    }),
    [],
  )
})

test('组件和功能模块不回引整页，业务模板共用带原因提示的禁用控件', () => {
  assert.deepEqual(
    runtime.filter(({ file, target }) => {
      if (!file.startsWith(web) || !target.startsWith(web)) return false
      if (file.startsWith(web + 'shared/')) return !target.startsWith(web + 'shared/')
      // Only the route table can dynamically mount full pages and top-level dialogs.
      if (file === web + 'app/App.vue') return false
      if (target.includes('/pages/') && !target.endsWith('.css')) return true
      if (featureOf(file) && target.startsWith(web + 'app/'))
        return !/\/app\/(?:studio|web)(?:\.ts)?$/.test(target)
      return (
        !!featureOf(target) &&
        featureOf(file) !== featureOf(target) &&
        !/^apps\/web\/src\/features\/[^/]+\/(?:public|ui)(?:\.ts)?$/.test(target)
      )
    }),
    [],
  )
  for (const [file, template] of templates) {
    if (file === web + 'shared/ui/Button.vue') continue
    assert.doesNotMatch(
      template,
      /<(?:button|input|select|textarea|Btn)\b(?:[^>"']|"[^"]*"|'[^']*')*?\s(?:v-bind:|:)?disabled(?=[\s=>/])/,
      file,
    )
    assert.doesNotMatch(template, /<span\s+[^>]*:title="[^"]+"\s*>\s*<Btn\b/, file)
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
  const locked = JSON.parse(readFileSync(resolve(root, 'package-lock.json'), 'utf8')).packages
  assert.deepEqual([...workspaces.keys()].sort(), [
    '@mira/api',
    '@mira/contracts',
    '@mira/domain',
    '@mira/executor',
    '@mira/runner',
    '@mira/web',
  ])
  for (const [name, dir] of workspaces) {
    const pkg = manifest(dir)
    assert.equal(locked['node_modules/' + name]?.resolved, dir)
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
          !(
            (testing(file) || !file.startsWith(dir + '/src/') || file === api + 'bootstrap/development.ts') &&
            pkg.devDependencies?.[dependency]
          )
        )
      }),
      [],
    )
  }
  for (const dir of ['', ...workspaces.values()]) {
    const pkg = manifest(dir)
    assert.deepEqual(
      Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).filter((key) =>
        /^(?:hono$|@hono\/)/.test(key),
      ),
      [],
    )
  }
})
