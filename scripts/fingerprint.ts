import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { relative, resolve } from 'node:path'

export const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

// Limit the digest to the repeatable build and the tests. User data, secrets,
// documentation and generated outputs are deliberately outside this set.
export const serverProjects = [
  'packages/contracts',
  'packages/domain',
  'packages/runner',
  'apps/api-hono',
  'apps/executor',
]
export const webOutput = () => resolve(process.env.MIRA_DIST || 'apps/web/dist')
export function sourceDigest(root = process.cwd()) {
  const files = [
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'tsconfig.base.json',
    'tsconfig.build.json',
    '启动 Mira.command',
    '验收完整方案.command',
  ]
  function collect(dir: string) {
    for (const entry of readdirSync(resolve(root, dir), { withFileTypes: true })) {
      if (
        [
          'node_modules',
          'dist',
          'target',
          'coverage',
          'reports',
          '.data',
          '.runtime',
          '.git',
          '__pycache__',
        ].includes(entry.name)
      )
        continue
      const path = dir + '/' + entry.name
      if (entry.isDirectory()) collect(path)
      else if (
        entry.isFile() &&
        /(?:\.(?:ts|mts|js|mjs|java|xml|sql|vue|css|html|svg|png|woff2|json|py|txt|md|csv|template|toml|ya?ml|dockerignore)|^Dockerfile|^jvm\.config)$/.test(
          entry.name,
        )
      )
        files.push(path)
    }
  }
  for (const dir of [
    'apps',
    'packages',
    'deploy',
    'examples',
    'scripts',
    'tests',
    'services',
    'platform',
    'spec',
  ])
    collect(dir)
  const digest = createHash('sha256')
  for (const path of files.sort()) digest.update(JSON.stringify([path, hash(resolve(root, path))]) + '\n')
  return digest.digest('hex')
}

export function serverManifest(root = process.cwd()) {
  const files: Record<string, string> = {}
  for (const project of serverProjects) {
    const dir = resolve(root, project, 'dist')
    if (!existsSync(dir)) continue
    for (const [file, sha] of Object.entries(buildManifest(dir))) files[project + '/dist/' + file] = sha
  }
  return files
}

// Older open tabs can still request a lazy chunk from a previous release.
// Ignore those extras, but bind every file used by this build to its bytes.
export function buildManifest(root: string) {
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile())
    .map((f) => relative(root, resolve(f.parentPath, f.name)))
    .sort()
  return Object.fromEntries(files.map((f) => [f, hash(resolve(root, f))]))
}

export function matchesBuild(expected: Record<string, string>, installed: Record<string, string>) {
  return (
    !!expected['index.html'] && Object.entries(expected).every(([key, value]) => installed[key] === value)
  )
}
