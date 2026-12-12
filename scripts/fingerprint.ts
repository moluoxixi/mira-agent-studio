import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { relative, resolve } from 'node:path'

export const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')

// Limit the digest to the repeatable build and the tests. User data, secrets,
// documentation and generated outputs are deliberately outside this set.
export function sourceDigest() {
  const files = [
    'index.html',
    'package.json',
    'package-lock.json',
    'tsconfig.json',
    'vite.config.ts',
    '启动 Mira.command',
    '验收完整方案.command',
  ]
  for (const dir of ['deploy', 'examples', 'public', 'src', 'shared', 'server', 'scripts', 'tests']) {
    for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (
        !f.isFile() ||
        !/(?:\.(?:ts|vue|css|svg|json|py|txt|md|csv|template|toml|ya?ml|dockerignore)|^Dockerfile)$/.test(
          f.name,
        )
      )
        continue
      files.push(relative(process.cwd(), resolve(f.parentPath, f.name)))
    }
  }
  const digest = createHash('sha256')
  for (const path of files.sort()) digest.update(JSON.stringify([path, hash(path)]) + '\n')
  return digest.digest('hex')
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
