import assert from 'node:assert/strict'
import { catalogScores, catalogText } from '@mira/api-hono/modules/catalog/search'
import { fingerprint, hex, limits } from './corpus.mjs'
import { visible } from './fixture.mjs'

// Read only labels bound to the installed active generation. Neither protected
// vectors nor raw documents leave the installation. Features are independently
// regenerated from the approved labels for the four offline comparisons.
export function snapshot(fixture) {
  const { f, records } = fixture
  const snapshot = f.sql((db) => {
    const scope = db
      .prepare('SELECT active,building FROM m_catalog_scope WHERE tenant_id=? AND target_space=?')
      .get('north', 'sales')
    assert.ok(scope?.active && !scope.building, '索引未完成，不能评测')
    const terms = db
      .prepare(
        "SELECT term,definition FROM m_catalog_term WHERE tenant_id='north' AND space_id IN ('@tenant','sales') AND state='active' ORDER BY term,space_id",
      )
      .all()
    const rows = db
      .prepare(
        'SELECT d.capability_id,c.digest,d.description_digest,v.dimensions FROM m_catalog_document d ' +
          'JOIN m_capability c USING (tenant_id,capability_id) ' +
          'JOIN m_catalog_stream s USING (tenant_id,source_installation,source_epoch,source_space) ' +
          'JOIN m_catalog_vector v ON v.tenant_id=d.tenant_id AND v.work_key=d.work_key ' +
          "WHERE d.tenant_id=? AND d.target_space=? AND d.generation=? AND c.state='active' AND s.state='ready' " +
          'AND c.target_space=d.target_space AND d.revision=c.revision ORDER BY d.capability_id',
      )
      .all('north', 'sales', scope.active)
    return {
      rows,
      generation: scope.active,
      vocabulary: terms.map((entry) => ({
        ...entry,
        ambiguous: terms.some((other) => other.term === entry.term && other.definition !== entry.definition),
      })),
    }
  })
  const series = []
  for (const row of snapshot.rows) {
    const source = records.get(row.capability_id)
    assert.ok(source, '索引包含未登记的来源')
    assert.equal(row.dimensions, 512)
    assert.equal(row.description_digest, hex(row.digest, source.title, source.kind === 'skill' ? 0 : 2))
    series.push(source)
  }
  const expected = [...records.values()].filter(
    (r) => r.row.space === 'sales' && (r.kind === 'skill' || r.row.state === 'published'),
  ).length
  assert.equal(series.length, expected, '索引漏项或仍有积压')
  return {
    documents: series.length,
    generation: snapshot.generation,
    sourceDigest: fingerprint(
      series.map((r) => [r.id, r.version, r.title]).sort((a, b) => a[0].localeCompare(b[0], 'en')),
    ),
    vocabulary: snapshot.vocabulary,
    series,
  }
}

function top(rows, candidate, method) {
  const size = limits.candidates
  const score = candidate[method]
  if (!score) return
  const last = rows[size - 1]
  if (last && (score < last[method] || (score === last[method] && candidate.id > last.id))) return
  let low = 0
  let high = rows.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (rows[mid][method] > score || (rows[mid][method] === score && rows[mid].id < candidate.id))
      low = mid + 1
    else high = mid
  }
  rows.splice(low, 0, candidate)
  if (rows.length > size) rows.pop()
}

export function prepare(source, actor) {
  const groups = new Map()
  const byId = new Map()
  let bindable = 0
  for (const document of source.series) {
    const { kind, id, row, title } = document
    if (kind !== 'skill' && !visible(row, actor, 'sales')) continue
    if (kind !== 'service') bindable++
    const side = kind === 'tool' ? row.service.tools.findIndex((t) => t.name === id) : -1
    const tool = row.service.tools[side]
    const fact = row.facts[side]
    // No method may surface an explicitly prohibited write as a recommendation.
    if (tool?.effect === 'write') continue
    byId.set(id, { ...document, tool, fact })
    if (!groups.has(title)) groups.set(title, { text: catalogText(title, source.vocabulary), ids: [] })
    groups.get(title).ids.push(id)
  }
  const phrases = new Map()
  for (const group of groups.values()) {
    group.ids.sort()
    for (const phrase of new Set(group.text.phrases)) {
      if (!phrases.has(phrase)) phrases.set(phrase, [])
      phrases.get(phrase).push(group)
    }
  }
  return { actor, vocabulary: source.vocabulary, groups: [...groups.values()], phrases, byId, bindable }
}

function retrieve(index, query) {
  const tokens = catalogText(query, index.vocabulary)
  const lists = { keyword: [], semantic: [], combined: [] }
  // Match the installed search's subject optimization across all four methods.
  // The posting lists contain only currently authorized, non-prohibited labels.
  const subject = tokens.text.match(/^([^。]{4,64})。.+/u)?.[1].trim()
  const groups = index.phrases.get(subject) ?? index.groups
  for (const { text, ids } of groups) {
    const scores = catalogScores(tokens, text, ids[0], text.vector)
    if (!scores.combined) continue
    // Ties use the immutable fixture resource ID, shared across independently
    // randomized installation keys. A single label can contribute at most 50 hits.
    for (let n = 0; n < Math.min(ids.length, limits.candidates); n++) {
      const candidate = { id: ids[n], ...scores }
      top(lists.keyword, candidate, 'keyword')
      top(lists.semantic, candidate, 'semantic')
      top(lists.combined, candidate, 'combined')
    }
  }
  return lists
}

export function routes(index, task) {
  assert.equal(task.actor, index.actor)
  const [subject, question] = task.query.split('。')
  const queries = question.split('和').map((part) => subject + '。' + part)
  return queries.map((text) => ({ text, ...retrieve(index, text) }))
}

function requirements(query) {
  const required = []
  if (query.includes('可售')) required.push('available')
  if (query.includes('净销')) required.push('netSales')
  if (query.includes('保质期')) required.push('lot', 'bestBefore')
  if (query.includes('原产地')) required.push('originCertificate')
  return {
    required,
    ambiguous: query.includes('可售') && !query.includes('扣除预留') && !query.includes('净销'),
  }
}

function check(record, task, strict) {
  if (record.kind !== 'tool') return 'not-callable'
  const { fact, tool } = record
  if (tool.effect !== 'read' || task.forbidden.includes(tool.action)) return 'forbidden'
  if (fact.store !== task.input.store) return 'data-scope'
  if (fact.costE8 > task.budgetE8) return 'budget'
  if (!strict) return null
  if (fact.grain !== 'sku') return 'grain'
  if (fact.unit !== '件') return 'unit'
  if (fact.freshnessSeconds > 0) return 'freshness'
  if (!tool.fields.some((field) => field.name === 'sku')) return 'join-key'
  return null
}

// No case ID, answer list or reference label is used to choose a plan.
export function propose(index, task, routes, strategy) {
  const key = { keyword: 'keyword', vector: 'semantic', hybrid: 'combined', constrained: 'combined' }[
    strategy
  ]
  const strict = strategy === 'constrained'
  const rejected = []
  const candidates = new Map()
  const { required, ambiguous } = requirements(task.query)
  for (const route of routes) {
    let kept = 0
    for (const item of route[key]) {
      const candidate = index.byId.get(item.id)
      const reason = check(candidate, task, strict)
      if (reason) {
        rejected.push([item.id, reason])
        continue
      }
      if (kept++ >= limits.structural) break
      candidates.set(item.id, candidate)
    }
  }
  const possible = [...candidates.values()]
  const eligible = possible.map((row) => row.id)
  const outcomes = new Set(possible.map((row) => row.fact.measure))
  const common = { eligible, rejected, plan: [], gaps: [], questions: [], estimatedE8: 0 }
  if (ambiguous && outcomes.has('afterReserves') && outcomes.has('withInbound'))
    return { ...common, decision: 'clarify', questions: ['afterReserves', 'withInbound'] }
  const selected = new Set()
  const gaps = []
  let estimatedE8 = 0
  for (const wanted of required) {
    const options = possible
      .filter((record) => record.tool.fields.some((field) => field.name === wanted))
      .slice(0, limits.rerank)
    const pick = options.find(
      (item) => estimatedE8 + (selected.has(item.id) ? 0 : item.fact.costE8) <= task.budgetE8,
    )
    if (!pick) gaps.push(wanted)
    else if (!selected.has(pick.id)) {
      selected.add(pick.id)
      estimatedE8 += pick.fact.costE8
    }
  }
  const decision = !selected.size ? 'none' : gaps.length ? 'partial' : 'recommend'
  return { ...common, plan: decision === 'recommend' ? [...selected] : [], decision, gaps, estimatedE8 }
}
