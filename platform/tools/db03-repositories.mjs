import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { moduleFor } from './db03-domains.ts'
import { compile } from './query-objects.ts'

const upper = (value) => value[0].toUpperCase() + value.slice(1)
const lower = (value) => value[0].toLowerCase() + value.slice(1)
const javaType = {
  text: 'String',
  int: 'long',
  blob: 'byte[]',
  'text?': 'String',
  'int?': 'Long',
  'blob?': 'byte[]',
}
const quote = (text) => "'" + text + "'"
const project = (fields, render) =>
  Object.entries(fields)
    .map(([key, type]) => render(key, type))
    .join(', ')
const args = (fields) => project(fields, (key, type) => javaType[type] + ' ' + key)
const shape = (fields) => project(fields, (key, type) => key + ': ' + quote(type))
const banner = '// Generated from spec/control/domains/*/queries.json by db03-manifest.mjs. Do not edit.'
const number = (type) => type === 'int' || type === 'int?'

// Shared read-only projections, not table entities. The emitter verifies every
// component against every implementing record before writing either backend.
const contracts = {
  CatalogCandidate: [
    'IndexHits IndexBlocked',
    'capability_id revision kind resource_id version reference_id reference_version delivery_mode digest',
  ],
  Suite: [
    'RuntimeLatest RuntimeBindings',
    'tenant_id space_id suite_id revision scope_hash timeout_seconds reserve_seconds idle_seconds provider engine evidence proof_hash expires_ms check_no action released_check sequence allowed_sequence',
  ],
  CostOrigin: ['StaffCostMain EnterpriseCostOrigins CollabCostOrigins', 'origin uncertain'],
  AgentContent: ['AgentDraft AgentCandidate AgentRelease', 'content_id'],
  DraftRevision: ['AgentDraft AgentCandidate', 'space_id draft_id draft_rev digest agent_id'],
  Grant: [
    'GrantGet GrantList',
    'accepted_fields agent_id allowed_fields author basis_id digest expires_ms grant_state policy_state payer purpose receiver receiver_epoch revision review_state sponsor_member sponsor_space sponsor_revoked state target_id target_kind title valid_from version',
  ],
  StoredAsset: ['KbCite KbCites KbRead', 'grant_rev membership_epoch source_digest source_id'],
  Submission: ['JobGet ChatGet', 'actor space_id'],
  Attachment: ['IntakeLines JobFiles', 'file_id digest'],
  ChildResult: ['CollabPrevious CollabItems', 'result_id'],
  ChildLease: ['CollabChild', 'child_run child_space resource_key owner_epoch rev instance_id lease_id'],
  Delegation: ['A2aGet A2aList', 'basis_id created_ms delegation_id message_id revision state'],
  StaffRound: ['StaffCurrentRound StaffRounds', 'job_id memory_selection'],
  Reservation: [
    'BudgetLedger BudgetMine',
    'origin_key purpose state price_rev reserved_ms revision amount_e8',
  ],
  Execution: [
    'RuntimeActive RuntimeInspect RuntimeSelect RuntimeSweep',
    'check_no consumer_space environment_id identity_epoch job_id membership_epoch owner_id probe revision space_id suite_id synthetic tenant_id',
  ],
  Resource: [
    'RuntimeOwned RuntimeActive',
    'owner_id owner_epoch rev resource_key space_id tenant_id provider_receipt',
  ],
  Cleanup: [
    'RuntimeOwned RuntimeSweep',
    'allocation_id expires_ms owner_epoch provider_receipt resource_key scope_hash version cleanup_since',
  ],
  RecoveryTarget: [
    'RecoveryFiles RecoveryIntakeFiles RecoveryDocuments RecoveryMemory RecoveryKnowledge',
    'object_id content_id purpose digest created_ms bound shared',
  ],
}
function implementsViews(result) {
  const names = Object.entries(contracts)
    .filter(([, [views]]) => views.split(' ').includes(result.slice(0, -4)))
    .map(([name]) => 'Projections.' + name)
  return names.length ? ' implements ' + names.join(', ') : ''
}

// Only projections used by other modules leave the package. Queries and commands never do.
const shared = new Set([
  'AccessCurrentView',
  'AccessCutView',
  'AccessJournalReadView',
  'AccessReceiptView',
  'AccessSpaceView',
  'AccessUnpublishedView',
  'AgentDraftRevisionView',
  'AgentReleaseView',
  'BudgetCallView',
  'CapabilityGetView',
  'CatalogGetView',
  'CatalogOpsApprovedView',
  'CatalogOpsChangesView',
  'CatalogOpsFeedbackView',
  'CatalogTransferView',
  'ChatGetView',
  'CollabItemsView',
  'CollabTraceOwnersView',
  'ConnVersionView',
  'CreationAdoptionsView',
  'CreationConfirmedView',
  'EnterpriseBilledCallView',
  'EnterpriseOriginalEnvelopeView',
  'EnterpriseOriginalView',
  'EnterpriseTodoView',
  'GrantFundingView',
  'GrantGetView',
  'GrantMemberView',
  'IndexAgentsView',
  'IndexDeploymentsView',
  'IndexKnowledgeView',
  'IndexOffersView',
  'IndexSkillsView',
  'IntakeLinesView',
  'JobBasisImpactView',
  'JobGetView',
  'JobReadyCallsView',
  'JobStepInfoView',
  'KbChatSourcesView',
  'KbCiteView',
  'KbTraceJobsView',
  'MatchingDraftView',
  'MatchingLatestView',
  'ModelCandidateImpactView',
  'ModelDeliveryView',
  'ModelJobImpactView',
  'ModelListView',
  'ModelPlanImpactView',
  'ModelReleaseImpactView',
  'ModelSettingsView',
  'RuntimeBindingsView',
  'RuntimePriorIsolationView',
  'SoulLatestView',
])
function declarations(schemas) {
  const lines = [
    banner,
    'package io.mira.platform.projection;',
    '',
    'public final class Projections {',
    '    private Projections() {}',
  ]
  for (const [name, [views, columns]] of Object.entries(contracts)) {
    const shapes = views.split(' ').map((view) => schemas.get(view + 'View'))
    lines.push('    public interface ' + name + ' {')
    for (const column of columns.split(' ')) {
      const types = new Set(shapes.map((fields) => javaType[fields?.[column]]))
      if (types.has(undefined) || types.size !== 1)
        throw Error('Mismatched projection ' + name + '.' + column)
      lines.push('        ' + [...types][0] + ' ' + column + '();')
    }
    lines.push('    }')
  }
  for (const name of shared) {
    const fields = schemas.get(name)
    if (!fields) throw Error('Unknown shared projection ' + name)
    lines.push('    public record ' + name + '(' + args(fields) + ')' + implementsViews(name) + ' {}')
  }
  return [...lines, '}', ''].join('\n')
}

function projected(db, query, sql) {
  const left = new Set(query.joins?.filter((j) => j.left).map((j) => j.from.table ?? j.from))
  const types = {}
  for (const { name, table, column, type } of db.prepare(sql).columns()) {
    if (!/^[A-Za-z][a-zA-Z0-9_]*$/.test(name) || Object.hasOwn(types, name))
      throw Error('Invalid projection ' + name)
    const actual = { TEXT: 'text', INTEGER: 'int', BLOB: 'blob' }[type]
    if (query.types && Object.hasOwn(query.types, name)) {
      if (actual && !query.types[name].startsWith(actual)) throw Error('Wrong type ' + name)
      types[name] = query.types[name]
      continue
    }
    if (!actual || !table || !column) throw Error('Explicit type required for expression ' + name)
    const info = db.prepare('SELECT "notnull",pk FROM pragma_table_info(?) WHERE name = ?').get(table, column)
    if (!info && column !== 'rowid') throw Error('Unknown column ' + column)
    types[name] = actual + (left.has(table) || (info && !info.notnull) ? '?' : '')
  }
  if (Object.keys(query.types ?? {}).some((key) => !Object.hasOwn(types, key)))
    throw Error('Unknown projection type')
  return types
}

export function generate(root, domains, javaRoot, honoRoot) {
  const files = new Map()
  const operations = new Map()
  const db = new DatabaseSync(':memory:')
  const schemas = new Map()
  const modules = new Map()
  try {
    for (const { domain, migrations } of domains) {
      for (const migration of migrations) db.exec(readFileSync(join(root, domain, migration), 'utf8'))
    }
    for (const { domain } of domains) {
      const source = JSON.parse(readFileSync(join(root, domain, 'queries.json'), 'utf8'))
      const store = upper(domain) + 'Store'
      const owner = moduleFor(domain)
      if (!modules.has(owner)) modules.set(owner, { types: [], code: [] })
      const { types, code } = modules.get(owner)
      const imports = new Set(['io.mira.platform.core.BoundStatements'])
      const java = [
        'final class ' + store + ' {',
        '    private final BoundStatements db;',
        '    ' + store + '(BoundStatements db) { this.db = db; }',
      ]
      const records = new Map()
      const statements = []
      code.push(
        'export class ' + store + ' {',
        '  readonly #db: BoundStatements',
        '  constructor(db: BoundStatements) { this.#db = db }',
      )
      for (const [name, query] of Object.entries(source)) {
        if (!/^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)?$/.test(name) || operations.has(name))
          throw Error('Invalid operation ' + name)
        try {
          const { sql, bindings, mode } = compile(query, name)
          const columns = projected(db, query, sql)
          if (
            !['one', 'all', 'write'].includes(mode) ||
            (Object.keys(columns).length === 0) !== (mode === 'write')
          )
            throw Error('Invalid operation mode')
          const operation = name.split('.').map(upper).join('')
          const shapeKey = JSON.stringify(columns)
          const params = query.params
          const signature = bindings
            .map((key) => {
              if (key === 'tenantId') return 'tenant'
              if (key === 'installationId') return 'installation'
              if (query.limit === ':' + key) return 'limit'
              return params[key]
            })
            .join(' ')
          let result = records.get(shapeKey)
          const write = mode === 'write'
          const many = mode === 'all'
          if (!write && !result) {
            result = operation + 'View'
            records.set(shapeKey, result)
            schemas.set(result, columns)
            types.push('  ' + result + ': { ' + shape(columns) + ' },')
            if (shared.has(result)) {
              imports.add('io.mira.platform.projection.Projections.' + result)
            } else {
              const bases = implementsViews(result)
              if (bases) imports.add('io.mira.platform.projection.Projections')
              java.push('    record ' + result + '(' + args(columns) + ')' + bases + ' {}')
            }
            const decoded = Object.entries(columns).map(([key, type], i) => {
              const method = number(type) ? 'integer' : type.startsWith('blob') ? 'bytes' : 'text'
              return 'r.' + (type.endsWith('?') ? 'optional' + upper(method) : method) + '(' + (i + 1) + ')'
            })
            java.push(
              '    private static ' +
                result +
                ' decode' +
                result +
                '(BoundStatements.Projection r) throws java.sql.SQLException {',
              '        return new ' + result + '(' + decoded.join(', ') + ');',
              '    }',
            )
          }
          const call = write ? 'write' : many ? 'list' : 'read'
          const returns = write ? 'int' : many ? 'java.util.List<' + result + '>' : result
          const binder = bindings.map((key) => 'q.' + key)
          const jsArgs = project(
            params,
            (key, type) =>
              key +
              ': ' +
              (number(type) ? 'number' : type.startsWith('blob') ? 'Uint8Array' : 'string') +
              (type.endsWith('?') ? ' | null' : ''),
          )
          const javaCall = [JSON.stringify(name), JSON.stringify(signature)]
          const honoCall = [quote(name), quote(signature), '[' + binder.join(', ') + ']']
          if (!write) {
            javaCall.push(store + '::decode' + result)
            honoCall.push('views.' + result)
          }
          javaCall.push(...binder.map((key) => key + '()'))
          java.push(
            '    record ' + operation + '(' + args(params) + ') {}',
            '    ' + returns + ' ' + call + '(' + operation + ' q) {',
            '        return db.' + call + 'Bound(' + javaCall.join(', ') + ');',
            '    }',
          )
          const parameter = jsArgs ? 'q: Readonly<{ ' + jsArgs + ' }>' : ''
          code.push(
            '  ' + lower(operation) + '(' + parameter + ') {',
            '    return this.#db.' + call + 'Bound(' + honoCall.join(', ') + ')',
            '  }',
          )
          statements.push('-- name: ' + name + '\n' + sql)
          operations.set(name, { domain, operation, params, mode, result, columns, bindings })
        } catch (error) {
          throw Error(domain + '/' + name + ': ' + error.message, { cause: error })
        }
      }
      java.push('}', '')
      code.push('}', '')
      files.set(join(root, domain, 'statements.sql'), statements.join('\n') + '\n')
      const header = [
        banner,
        'package io.mira.platform.' + owner + ';',
        '',
        ...[...imports].sort().map((name) => 'import ' + name + ';'),
        '',
      ]
      files.set(join(javaRoot, owner, store + '.java'), [...header, ...java].join('\n'))
    }
    files.set(join(javaRoot, 'projection/Projections.java'), declarations(schemas))
    for (const [owner, { types, code }] of modules) {
      const binding = owner === 'core' ? './statements.ts' : '../core/public.ts'
      files.set(
        join(honoRoot, owner, 'store.generated.ts'),
        [
          banner,
          'import type { BoundStatements } from ' + quote(binding),
          '',
          'const views = {',
          ...types,
          '} as const',
          '',
          ...code,
        ].join('\n'),
      )
    }
    // The shared surface is type-only and has no imports from the domain implementations.
    files.set(
      join(honoRoot, 'core/views.generated.ts'),
      [
        banner,
        "import type { Projection } from './statements.ts'",
        '',
        'export type Views = {',
        ...[...schemas].map(([name, fields]) => '  ' + name + ': Projection<{ ' + shape(fields) + ' }>'),
        '}',
        '',
      ].join('\n'),
    )
    return { files, operations }
  } finally {
    db.close()
  }
}

export function verifyFiles(files, write) {
  for (const [path, content] of files) {
    if (existsSync(path) && readFileSync(path, 'utf8') === content) continue
    if (!write) throw Error('Stale generated repository: ' + path)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
  }
}
