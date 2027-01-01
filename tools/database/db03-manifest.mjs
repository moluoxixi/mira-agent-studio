import { generate, verifyFiles } from './db03-repositories.mjs'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../../spec/control/domains/', import.meta.url))
const destination = join(root, '..', 'manifest.json')
const domains = readdirSync(root, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => d.name)
  .sort()
const write = process.argv[2] === '--write'
const plan = []
for (const domain of new Set(['core', 'access', 'budget', ...domains])) {
  if (!/^[a-z][a-z0-9]*$/.test(domain)) throw Error('Invalid domain ' + domain)
  const migrations = readdirSync(join(root, domain))
    .filter((name) => name.endsWith('.sql') && name !== 'statements.sql')
    .sort()
  if (!migrations.length) throw Error('Incomplete ' + domain)
  plan.push({ domain, migrations })
}
const java = fileURLToPath(new URL('../../apps/api-java/src/main/java/io/mira/platform/', import.meta.url))
const hono = fileURLToPath(new URL('../../apps/api-hono/src/modules/', import.meta.url))
const output = generate(root, plan, java, hono)
verifyFiles(output.files, write)
const files = []
for (const { domain, migrations } of plan) {
  const names = [...migrations, 'statements.sql']
  for (const [index, name] of names.entries()) {
    if (name !== 'statements.sql' && name !== String(index + 1).padStart(3, '0') + '.sql')
      throw Error('Out of order ' + domain + '/' + name)
    const bytes = readFileSync(join(root, domain, name))
    files.push({
      name: 'domains/' + domain + '/' + name,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    })
  }
}
const result = JSON.stringify({ version: 'DB03', files }, null, 2) + '\n'
if (write) {
  const temp = destination + '.' + process.pid
  writeFileSync(temp, result, { flag: 'wx' })
  renameSync(temp, destination)
} else if (readFileSync(destination, 'utf8') !== result) {
  throw Error('DB03 manifest out of date')
}
