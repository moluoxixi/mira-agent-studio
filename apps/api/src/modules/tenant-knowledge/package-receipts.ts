import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { hash, requireThat } from './access.ts'
import { packages } from './providers/index.ts'

// Identity of the loaded reader's implementation, separate from its portable contract.
export function packageReceipts(root: string) {
  const names: string[] = packages()
  const selected = process.env.MIRA_KB_PACKAGES?.split(',') ?? names
  requireThat(new Set(selected).size === selected.length && selected.every((name) => names.includes(name)))
  const suffix = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
  const source = (name: string) => readFileSync(new URL(name + suffix, import.meta.url), 'utf8')
  const adapter = (name: string) =>
    readFileSync(new URL(import.meta.resolve('@mira/domain/knowledge-providers/' + name)), 'utf8')
  const common = readFileSync(join(root, 'statements.sql'), 'utf8')
  const result = new Map<string, { build: string; configured: boolean }>()
  for (const id of names) {
    const code = [
      source('./knowledge'),
      source('./providers/index'),
      adapter('pages'),
      source('./providers/strict-json'),
      adapter('contract'),
      adapter(id),
    ]
    const build = hash(
      'nest-package-v1',
      id,
      hash(common),
      hash(source('./access')),
      ...code.map((v) => hash(v)),
    )
    result.set(id, { build, configured: selected.includes(id) })
  }
  return result
}
