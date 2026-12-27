import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../v1/migrations/db03/', import.meta.url))
const destination = join(root, 'manifest.json')
const domains = readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort()
const files = []
for (const domain of new Set(['core', 'access', 'budget', ...domains])) {
  if (!/^[a-z][a-z0-9_-]*$/.test(domain)) throw Error('Invalid domain ' + domain)
  const names = readdirSync(join(root, domain))
    .filter((name) => name.endsWith('.sql'))
    .sort()
  if (!names.length) continue
  if (names.at(-1) !== 'statements.sql' || names.length < 2) throw Error('Incomplete ' + domain)
  for (const [index, name] of names.entries()) {
    if (name !== 'statements.sql' && name !== String(index + 1).padStart(3, '0') + '.sql')
      throw Error('Out of order ' + domain + '/' + name)
    const bytes = readFileSync(join(root, domain, name))
    files.push({ name: domain + '/' + name, sha256: createHash('sha256').update(bytes).digest('hex') })
  }
}
const result = JSON.stringify({ version: 'DB03', files }, null, 2) + '\n'
if (process.argv[2] === '--write') {
  const temp = destination + '.' + process.pid
  writeFileSync(temp, result, { flag: 'wx' })
  renameSync(temp, destination)
} else if (readFileSync(destination, 'utf8') !== result) {
  throw Error('DB03 manifest out of date')
}
