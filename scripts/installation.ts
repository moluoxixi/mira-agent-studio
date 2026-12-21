import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Check package versions and local workspace links before starting from Finder.
function manifest(dir: string) {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
}
function installed(parent: string, name: string) {
  const nested = join(parent, 'node_modules', name)
  return existsSync(join(nested, 'package.json')) ? nested : join('node_modules', name)
}
function matches() {
  const { packages } = JSON.parse(readFileSync('package-lock.json', 'utf8'))
  const dirs = Object.keys(packages).filter((d) => /^(apps|packages)\/[^/]+$/.test(d))
  if (!dirs.length) return false
  for (const dir of ['', ...dirs]) {
    const pkg = manifest(dir)
    if (dir && realpathSync(join('node_modules', pkg.name)) !== realpathSync(resolve(dir))) return false
    for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
      if (manifest(installed(dir, name)).version !== version) return false
    }
  }
  for (const [parent, overrides] of Object.entries(manifest('').overrides) as [
    string,
    Record<string, string>,
  ][]) {
    for (const [name, version] of Object.entries(overrides)) {
      if (manifest(installed(join('node_modules', parent), name)).version !== version) return false
    }
  }
  return true
}

try {
  if (!matches()) process.exitCode = 1
} catch {
  process.exitCode = 1
}
