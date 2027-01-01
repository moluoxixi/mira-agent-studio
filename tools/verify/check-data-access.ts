import { posix } from 'node:path'
import ts from 'typescript'

// Tested against the checked-in repositories. Generated adapters are compared byte for
// byte with their source by the manifest check before their low-level bindings are trusted.
const java = 'apps/api-java/src/main/java/io/mira/platform/core/'
const hono = 'apps/api-hono/src/modules/core/'
const drivers = new Set([
  java + 'Database.java',
  java + 'BoundStatements.java',
  java + 'Migrations.java',
  java + 'Witness.java',
  hono + 'database.ts',
  hono + 'statements.ts',
  hono + 'migrations.ts',
  hono + 'lease.ts',
  hono + 'witness.ts',
  'packages/server/src/authority.ts',
  'packages/server/src/repository.ts',
  'apps/gateway/src/schema.ts',
  'apps/gateway/src/vault-schema.ts',
  'apps/gateway/src/onboarding-schema.ts',
  'apps/identity/src/schema.ts',
  'apps/portal/src/schema.ts',
])
const business =
  /^(?:apps\/(?:api-hono|gateway|identity|portal|stock-mcp)\/src|apps\/api-java\/src\/main\/java|packages\/server\/src)\//
const checks: [string, RegExp][] = [
  [
    'driver',
    /['"](?:node:sqlite|better-sqlite3|sqlite3|pg|postgres)['"]|\b(?:java\.sql\.(?!SQLException\b)|org\.sqlite\.|javax\.sql\.|org\.springframework\.jdbc\.)/,
  ],
  [
    'native SQL',
    /\b(?:SELECT\s+(?:\*|[\w.]+(?:\s*,\s*[\w.]+)*)\s+FROM|INSERT\s+(?:OR\s+\w+\s+)?INTO|DELETE\s+FROM|UPDATE\s+\w+\s+SET|CREATE\s+(?:UNIQUE\s+)?(?:TABLE|TRIGGER|INDEX)|ALTER\s+TABLE)\b/i,
  ],
  ['driver method', /\.(?:prepare|prepareStatement|createStatement|executeQuery|executeUpdate)\s*\(\s*['"`]/],
  [
    'SQL fragment',
    /(?:\brawSql\b|['"]rawSql['"])\s*:|(?:\braw\b|['"]raw['"])\s*:\s*['"`][^'"`]*(?:[ ?=;(),]|\\[nr])/i,
  ],
  [
    'untyped binding',
    /\b(?:readBound|listBound|writeBound|prepareStatement|createStatement|executeQuery|executeUpdate)\b/,
  ],
  [
    'positional query',
    /\.\s*(?:one|all|update)\s*\(\s*['"`][a-z][a-z0-9.]*['"`]|\b(?:db|database|store)(?:\(\))?\s*(?:\.|\[\s*['"])(?:one|all|update|readBound|listBound|writeBound)\b/i,
  ],
  [
    'driver alias',
    /\{[^{}]*\b(?:one|all|update|prepare|readBound|listBound|writeBound)\b[^{}]*\}\s*=\s*(?:(?:this|self)\.)?(?:db|store|database)\b/,
  ],
  [
    'storage row',
    /\bDatabase\.Row\b|\bimport\s+(?:type\s+)?\{[^}]*\bRow\b[^}]*\}\s+from\s+['"][^'"]*(?:core|database)/,
  ],
]

// An aliased or re-exported value also exposes the generic statement factory.
function borrowsDriver(file: string, code: string) {
  if (file.endsWith('.java') || !code.includes('repository')) return false
  function repository(path: string) {
    const name = path.split(/[?#]/, 1)[0]
    if (name === '@mira/server/repository') return true
    return posix.join(posix.dirname(file), name).replace(/\.[jt]s$/, '') === 'packages/server/src/repository'
  }
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false)
  for (const node of source.statements) {
    if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node))) continue
    const name = node.moduleSpecifier
    if (!name || !ts.isStringLiteralLike(name)) continue
    if (!repository(name.text)) continue
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      const items = clause?.namedBindings
      if (
        clause?.isTypeOnly &&
        !clause.name &&
        items &&
        ts.isNamedImports(items) &&
        items.elements.length === 1 &&
        (items.elements[0].propertyName || items.elements[0].name).text === 'Connection'
      )
        continue
    }
    return true
  }
  function visit(node: ts.Node): boolean {
    if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      const target = node.arguments[0]
      if (target && ts.isStringLiteralLike(target) && repository(target.text)) return true
    }
    if (
      ts.isExternalModuleReference(node) &&
      ts.isStringLiteralLike(node.expression) &&
      repository(node.expression.text)
    )
      return true
    return ts.forEachChild(node, (child) => visit(child) || undefined) ?? false
  }
  return visit(source)
}

export function borrowsStore(file: string, target: string) {
  const pattern = /^apps\/api-hono\/src\/modules\/([^/]+)\//
  target = posix.normalize(target.split(/[?#]/, 1)[0].replace(/^@mira\/api-hono\//, 'apps/api-hono/src/'))
  const owner = target.match(pattern)?.[1]
  return (
    !!owner &&
    /\/store\.generated(?:\.[cm]?[jt]s)?$/.test(target) &&
    (file.match(pattern)?.[1] !== owner || file.endsWith('/public.ts'))
  )
}

function reachesPrivateStore(file: string, code: string) {
  if (!/\.[cm]?[jt]s$/.test(file) || !code.includes('store.generated')) return false
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, false)
  function visit(node: ts.Node): boolean {
    if (ts.isStringLiteralLike(node) && node.text.includes('store.generated')) {
      const path = node.text.split('?')[0]
      if (borrowsStore(file, path.startsWith('.') ? posix.join(posix.dirname(file), path) : path)) return true
    }
    return ts.forEachChild(node, (child) => visit(child) || undefined) ?? false
  }
  return visit(source)
}

export function violations(file: string, code: string, generated: ReadonlySet<string> = new Set()) {
  if (
    !business.test(file) ||
    /(?:\.test\.|\/tests?\/|\.integration\.)/.test(file) ||
    drivers.has(file) ||
    generated.has(file)
  )
    return []
  const issues = checks.filter(([, pattern]) => pattern.test(code)).map(([reason]) => reason)
  if (reachesPrivateStore(file, code)) issues.push('foreign store')
  if (borrowsDriver(file, code)) issues.push('driver factory')
  return issues
}
