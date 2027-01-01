import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { serverProjects } from './fingerprint.ts'

const root = fileURLToPath(new URL('../../', import.meta.url))
const stage = process.env.MIRA_ACCEPTANCE_BUILD
function node(...args: string[]) {
  const child = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status ?? 1)
}

const compiled = new Set<string>()
function compile(project: string) {
  if (!serverProjects.includes(project)) throw Error('未知构建目标 ' + project)
  if (compiled.has(project)) return
  compiled.add(project)
  const { dependencies } = JSON.parse(readFileSync(resolve(root, project, 'package.json'), 'utf8'))
  for (const name of Object.keys(dependencies ?? {})) {
    if (name.startsWith('@mira/')) compile(name.replace('@mira/', 'packages/'))
  }
  const dir = resolve(stage || root, project, 'dist')
  if (existsSync(dir) && lstatSync(dir).isSymbolicLink()) throw Error('请使用独立的构建目录 ' + dir)
  console.log('编译 ' + project)
  node('node_modules/typescript/bin/tsc', '-p', project + '/tsconfig.build.json', '--outDir', dir)
  // tsc leaves obsolete outputs after a rename. Only prune generated JavaScript
  // from a project's own dist, after successful compilation.
  if (stage) return
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.js')) continue
    const file = resolve(entry.parentPath, entry.name)
    const name = relative(dir, file).replace(/\.js$/, '.ts')
    if (!existsSync(resolve(root, project, 'src', name)) || /\.(?:test|integration|e2e)\.ts$/.test(name))
      unlinkSync(file)
  }
}

// Vite uses its working directory when naming shared chunks. Always run it
// from the repository root, even when invoked from the Web workspace.
function buildWeb(args: string[]) {
  const index = args.indexOf('--outDir')
  if (index >= 0 && args[index + 1]) args[index + 1] = resolve(args[index + 1])
  const out = stage ? ['--outDir', resolve(stage, 'apps/web/dist')] : args
  node('node_modules/vite/bin/vite.js', 'build', 'apps/web', ...out)
}

const args = process.argv.slice(2)
if (args[0] === '--project') {
  if (args[1] === 'apps/web') buildWeb(args.slice(2))
  else compile(args[1])
} else {
  for (const project of serverProjects) compile(project)
  buildWeb(args)
}
