import type { Origin } from '@mira/contracts/knowledge'
import { isLibrary } from '@mira/domain/knowledge'
import {
  effectiveEdition,
  verdicts,
  type PolicyCheckOptions,
  type PolicyCitation,
  type PolicyFinding,
  type PolicyIssue,
  type PolicyVerification,
} from '@mira/domain/policy-doc'
import type { PolicyDocument, PolicyEdition } from '@mira/contracts/policies'
import type { Service } from '@mira/contracts/mcp'
import type { Space } from '@mira/domain/types'
import { allow, fingerprint, required } from '@mira/runner/guards'
import { splitText } from './knowledge.ts'
import { libraryScope, sourcesAvailable } from './library-access.ts'
import { original } from './policy-doc-source.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

type Rule = { source: Space; library: Service; local: Service; rule: PolicyDocument }
type Basis = Rule & { edition: PolicyEdition; line: string; citation: PolicyCitation }
const normalize = (s: string) => s.normalize('NFKC').replace(/\s+|(?<=\d),(?=\d{3}(?:\D|$))/gu, '')
export const sentences = (s: string) =>
  s
    .split(/[。！？!?；;\n]+/)
    .map((x) => x.trim())
    .filter(Boolean)
export function paragraph(store: Store, team: string, library: string, doc: string, v: number, part: number) {
  const row = required(
    store.db
      .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
      .get(team, library, doc, v),
    '无法核实该版本原文',
  )
  return required(splitText(String(row.body))[part - 1], '未找到这个段落')
}
export function currentBasis(store: Store, r: Rule, at = Date.now()): Basis | undefined {
  const e = effectiveEdition(r.rule, at)
  if (!e) return
  const line = required(
    sentences(paragraph(store, r.source.id, r.library.id, e.doc, e.v, e.part))[e.sentence - 1],
    '无法定位已批准原句',
  )
  const citation: PolicyCitation = {
    library: r.local.id,
    doc: e.doc,
    version: e.v,
    part: String(e.part),
    sentence: e.sentence,
    topic: e.topic,
    scope: e.scope,
    name: e.meta.name,
    from: Math.max(e.from, e.decided!),
    until: e.until,
    ...(r.local.policy?.link ? { link: r.local.policy.link } : {}),
  }
  return { ...r, edition: e, line: normalize(line), citation }
}

function rules(team: Space, principals: string[], libraries: string[], origins: Origin[]) {
  const result: Rule[] = []
  let formal = false
  let fallback: { source: Space; library: Service } | undefined
  for (const id of new Set([...libraries, ...origins.map((o) => o.library)])) {
    const local = required(team.services.find((s) => s.id === id))
    if (!isLibrary(local)) continue
    const docs = libraryScope(team, local, principals)
    const { team: source, service: library } = local.policy?.link ? original(local) : { team, service: local }
    if (library.policy?.formal || library.policy?.policies?.length) {
      formal = true
      fallback ??= { source, library }
    }
    for (const rule of library.policy?.policies || [])
      if (!docs || docs.includes(rule.doc)) result.push({ source, library, local, rule })
  }
  return { result, formal, fallback }
}
function assigned(team: Space, who?: string) {
  return (
    team.members.find((m) => m.id === who && !m.digital)?.id ||
    required(team.members.find((m) => m.role === 'owner')).id
  )
}
export function recordIssue(
  store: Store,
  r: { source: Space; library: Service; rule?: PolicyDocument },
  q: string,
  reason: PolicyIssue['reason'],
) {
  const { source, library, rule } = r
  const e = rule && (effectiveEdition(rule) || rule.editions.filter((e) => e.decision === 'approved').at(-1))
  // Only the approved topic and a one-way grouping key leave the caller's context.
  // Do not persist prompts, answers, user IDs, delegation IDs or unapproved excerpts.
  const id = fingerprint([source.id, library.id, rule?.doc, reason, normalize(q).toLowerCase()])
  const row = store.db.prepare('SELECT body FROM policyIssues WHERE team=? AND id=?').get(source.id, id)
  const was = row && (JSON.parse(String(row.body)) as PolicyIssue)
  const now = Date.now()
  const issue: PolicyIssue = {
    id,
    library: library.id,
    doc: rule?.doc,
    topic: e ? e.scope + ' · ' + e.topic : '未匹配到现行条款',
    owner: assigned(source, rule?.owner),
    reason,
    first: was?.first ?? now,
    last: now,
    count: (was?.count || 0) + 1,
    ...(was?.result ? { result: was.result, resolvedBy: was.resolvedBy } : {}),
  }
  store.db
    .prepare('INSERT INTO policyIssues VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body')
    .run(id, source.id, library.id, JSON.stringify(issue))
  store.touch(source.id)
}
function amounts(line: string) {
  return [...line.matchAll(/(?<![.\d,-])(\d{1,10}(?:\.\d{1,2})?)(万?)元/g)].map(
    (m) => Math.round(Number(m[1]) * 100) * (m[2] ? 10000 : 1),
  )
}
function period(line: string) {
  return /每日|每天|每晚|每夜|\/天|一天|一晚|日均/.test(line)
    ? '每日'
    : /每月|\/月/.test(line)
      ? '每月'
      : /每次|\/次/.test(line)
        ? '每次'
        : ''
}
function condition(line: string) {
  if (/不超过|不得超过|上限|最高|限额|封顶/.test(line)) return '上限'
  if (/及以上|含本数|大于等于|达到|不少于|≥/.test(line)) return '达到'
  if (/超过|高于|大于|>/.test(line)) return '超过'
  if (/审批门槛|审批起点|起批/.test(line)) return '达到'
  return ''
}
function fingerprintRule(b: Basis) {
  // Preserve exceptions, exclusions and negations. Equivalent amounts may
  // describe incompatible rules, even with identical periods and operators.
  return b.line
    .replace(/每天/g, '每日')
    .replace(/(需|须)审批/g, '须审批')
    .replace(/(\d+)\.0{1,2}(?=万?元)/g, '$1')
}
// A second document may contradict a saved clause without changing its own
// version. Only compare rules the same principals can still use.
export function conflictingMemoryRule(store: Store, team: Space, principals: string[], origins: Origin[]) {
  const formal = origins.filter((o) => o.topic && o.scope)
  if (!formal.length) return false
  try {
    const { result } = rules(team, principals, [], formal)
    const grouped = new Map<string, string>()
    for (const rule of result) {
      const e = effectiveEdition(rule.rule)
      if (!e || !formal.some((o) => o.topic === e.topic && o.scope === e.scope)) continue
      const key = JSON.stringify([e.topic, e.scope])
      const value = fingerprintRule(required(currentBasis(store, rule)))
      if (grouped.has(key) && grouped.get(key) !== value) return true
      grouped.set(key, value)
    }
    return formal.some((o) => !grouped.has(JSON.stringify([o.topic, o.scope])))
  } catch {
    return true
  }
}
const conditional =
  /例外|除外|仅限|仅适用|另行|特殊|职级|限于|仅对|节假日|不含|每人|多人|单人|双人|不适用|如果|否则|无需|无须|不需|不予|免审|不受|豁免|除非|但/
function cited(b: Basis, origins: Origin[]) {
  const c = b.citation
  return origins.some(
    (o) =>
      o.library === c.library &&
      o.doc === c.doc &&
      o.version === c.version &&
      o.part === c.part &&
      o.scope === c.scope &&
      o.topic === c.topic &&
      o.link === c.link,
  )
}

const cities = (s: string) =>
  s.match(
    /北京|天津|上海|重庆|深圳|广州|杭州|南京|成都|武汉|西安|苏州|厦门|青岛|长沙|郑州|合肥|福州|宁波|东莞|佛山|无锡|济南|珠海|昆明|南宁|沈阳|大连|哈尔滨|长春|贵阳|三亚|海口|南昌|太原|兰州|乌鲁木齐/g,
  ) || []

// A current rule for one part of a question must not cover a missing second
// part. Retiring a duplicate does not invalidate a still-current equivalent.
function missingCoverage(q: string, candidates: Rule[], current: Basis[]) {
  const missing = new Map<string, { rule: Rule; reason: 'expired' | 'missing' }>()
  if (!current.length) return missing
  for (const rule of candidates) {
    for (const e of rule.rule.editions) {
      if (e.decision !== 'approved' || !q.includes(e.topic) || (e.scope !== '全团队' && !q.includes(e.scope)))
        continue
      if (current.some((b) => b.edition.scope === e.scope && b.edition.topic === e.topic)) continue
      missing.set(JSON.stringify([e.scope, e.topic]), {
        rule,
        reason: e.until <= Date.now() ? 'expired' : 'missing',
      })
    }
  }
  const regional = current.find((b) => cities(b.edition.scope).length)
  if (regional)
    for (const city of cities(q)) {
      if (current.some((b) => b.edition.scope.includes(city))) continue
      if ([...missing.values()].some(({ rule }) => rule.rule.editions.some((e) => e.scope.includes(city))))
        continue
      missing.set(city, { rule: regional, reason: 'missing' })
    }
  return missing
}

export function assertPolicyCurrent(
  store: Store,
  team: Space,
  principals: string[],
  origins: Origin[] = [],
  options: PolicyCheckOptions = {},
) {
  allow(principals.length, '缺少知识库访问身份')
  const q = normalize(options.question || '')
  const needsPolicy = options.operation && /现行制度|审批门槛|正式制度/.test(q)
  if (!origins.length && !options.libraries?.length) {
    allow(!needsPolicy, '未有获准的现行制度，请联系知识负责人')
    return
  }
  const live = store.space(principals[0], team.id).team
  allow(sourcesAvailable(live, origins, principals), '引用的资料已撤权、过期或换版，请重新获取现行依据并复核')
  const { result, formal, fallback } = rules(live, principals, options.libraries || [], origins)
  if (!options.operation) return
  if (!formal) {
    allow(!needsPolicy, '未有获准的现行制度，请联系知识负责人')
    return
  }
  const applicable = result.flatMap((r) => {
    const b = currentBasis(store, r)
    return b && q.includes(b.edition.topic) && (b.edition.scope === '全团队' || q.includes(b.edition.scope))
      ? [b]
      : []
  })
  if (!applicable.length) {
    const r =
      result.find((r) => r.rule.editions.some((e) => e.decision === 'approved' && q.includes(e.topic))) ||
      fallback
    if (r) recordIssue(store, r, q, 'missing')
    allow(false, '无适用的现行制度，业务操作已暂停，请联系知识负责人')
  }
  const missing = missingCoverage(q, result, applicable)
  for (const { rule, reason } of missing.values()) recordIssue(store, rule, q, reason)
  allow(!missing.size, '部分适用范围缺少现行制度，业务操作已暂停，请联系知识负责人')
  for (const b of applicable) {
    const same = applicable.filter(
      (other) => other.edition.topic === b.edition.topic && other.edition.scope === b.edition.scope,
    )
    if (same.some((other) => fingerprintRule(other) !== fingerprintRule(b))) {
      for (const r of same) recordIssue(store, r, q, 'conflict')
      allow(false, '现行制度冲突，操作已暂停，请人工复核')
    }
    if (/审批|审核/.test(b.line)) {
      const limit = amounts(b.line)
      const requested = amounts(q)
      allow(
        limit.length === 1 &&
          requested.length === 1 &&
          !conditional.test(b.line) &&
          ['达到', '超过'].includes(condition(b.line)) &&
          (requested[0] < limit[0] || (requested[0] === limit[0] && condition(b.line) === '超过')),
        '已达到现行审批门槛或金额无法核实，须人工审批，不能直接放行',
      )
    }
  }
}

function outcome(findings: PolicyFinding[]): PolicyVerification {
  const status = findings.some((f) => f.status === 'error')
    ? 'error'
    : findings.some((f) => f.status === 'unknown')
      ? 'unknown'
      : 'verified'
  return {
    status,
    label: verdicts[status],
    checkedAt: Date.now(),
    findings,
    next:
      status === 'verified'
        ? '可按版本和段落查看当时依据，续办前重新核对。'
        : status === 'error'
          ? '请按差异更正后重新核验，业务操作仍须独立授权。'
          : '请补充适用条件或联系知识负责人复核。',
  }
}

export function missingPolicy(store: Store, team: Space, library: Service, question: string) {
  const source = library.policy?.link ? original(library) : { team, service: library }
  recordIssue(store, { source: source.team, library: source.service }, question, 'missing')
  return outcome([unknown('本库缺少经批准的适用制度，请联系知识负责人补录。')])
}

const unknown = (message: string, citations: PolicyCitation[] = []): PolicyFinding => ({
  status: 'unknown',
  message,
  kind: 'inference',
  citations,
})
function compare(b: Basis, question: string, answer: string, scopes: string[]): PolicyFinding {
  const { scope, topic } = b.edition
  const citations = [b.citation]
  const result = (
    status: PolicyFinding['status'],
    message: string,
    kind: PolicyFinding['kind'] = 'quote',
  ): PolicyFinding => ({ status, message, kind, citations })
  const q = normalize(question)
  const a = normalize(answer).replace(/[。！!]+$/, '')
  const other = scopes.some((s) => s !== '全团队' && s !== scope && a.includes(s))
  if (scope !== '全团队' && (other || cities(a).some((c) => !scope.includes(c))))
    return result('error', '适用范围不符，问题对应「' + scope + '」，回答引用了其他地区或对象。')
  if (period(q) && period(b.line) && period(q) !== period(b.line))
    return unknown('问题与原文的计量周期不一致，请补充适用标准。', citations)
  if (a === b.line) return result('verified', '与生效制度的原句一致。')
  const rule = amounts(b.line)
  const actual = amounts(a)
  const when = period(b.line)
  const op = condition(b.line)
  if (period(a) && when && period(a) !== when)
    return result('error', '计量周期不符，原文按' + when + '计算。')
  if (condition(a) && op && condition(a) !== op) return result('error', '条件不符，原文规定「' + op + '」。')
  if (
    rule.length !== 1 ||
    !op ||
    conditional.test(b.line) ||
    conditional.test(q) ||
    /可能|大概|推测|估算|不确定|不适用|或者|并非|不是|无需|免审|不需要|不得报销|未规定/.test(a)
  )
    return unknown('仅能定位相关原文，推断或附加条件没有直接依据。', citations)
  const days = q.match(/(\d{1,3})(?:晚|天|夜)/g)
  if (when === '每日' && op === '上限' && days?.length === 1 && /总|合计|共计|一共/.test(q + a)) {
    const n = parseInt(days[0], 10)
    const total = n * rule[0]
    if (
      !n ||
      !actual.length ||
      actual.length > 2 ||
      /[+\-÷]|折扣|税|人均|间房|\d+人/.test(q + a) ||
      !/^(?:合计|总共|共计|共|一共|总额|总计|总上限)?(?:为|是)?\d+(?:\.\d{1,2})?万?元$/.test(a)
    )
      return unknown('计算涉及额外条件，请人工复核。', citations)
    const ok = actual.at(-1) === total && (actual.length === 1 || actual[0] === rule[0])
    return result(
      ok ? 'verified' : 'error',
      '按每日 ' + rule[0] / 100 + ' 元 × ' + n + ' 天，应为 ' + total / 100 + ' 元。',
      'calculation',
    )
  }
  if (actual.length !== 1 || (when && !period(q + a)))
    return unknown('请给出唯一金额及与原文一致的周期。', citations)
  if (actual[0] !== rule[0])
    return result(
      'error',
      '回答为 ' + actual[0] / 100 + ' 元，' + scope + '的' + topic + '标准为 ' + rule[0] / 100 + ' 元。',
    )
  // A matching number alone is insufficient. Do not bless novel conditions,
  // unsupported qualifiers or unrelated conclusions in the same sentence.
  const rest = a
    .replaceAll(scope, '')
    .replaceAll(topic, '')
    .replace(/\d+(?:\.\d+)?万?元|[，,：:、。]/g, '')
    .replace(/每人|双人|每套/g, '额外条件')
    .replace(
      /每日|每天|每晚|每夜|\/天|一天|一晚|每月|\/月|每次|\/次|不得超过|不超过|上限|最高|限额|封顶|规定|标准|费用|金额|为|是|的|市|费|人民币/g,
      '',
    )
  if (
    rest ||
    (when && period(q + a) !== when) ||
    (/审批|审核/.test(b.line) && a !== b.line && !/门槛|标准|额度|金额/.test(q))
  )
    return unknown('金额相同，但无法逐项确认回答的其他条件。', citations)
  return result('verified', '适用范围、条件和金额与现行原文一致。')
}

export function verifyPolicyAnswer(
  store: Store,
  team: Space,
  principals: string[],
  question: string,
  answer: string,
  origins: Origin[] = [],
  libraries: string[] = [],
): PolicyVerification | undefined {
  if (!origins.length && !libraries.length) return
  let resolved: ReturnType<typeof rules>
  try {
    const fresh = store.space(principals[0], team.id).team
    if (!sourcesAvailable(fresh, origins, principals)) {
      if (sourcesAvailable(fresh, origins, principals, 'history')) {
        const stale = rules(fresh, principals, libraries, origins).result.find((r) =>
          origins.some((o) => o.library === r.local.id && o.doc === r.rule.doc),
        )
        if (stale)
          recordIssue(store, stale, question, effectiveEdition(stale.rule) ? 'incomplete' : 'expired')
      }
      return outcome([unknown('引用已变化或当前无权查阅，请重新检索。')])
    }
    resolved = rules(fresh, principals, libraries, origins)
  } catch {
    return outcome([unknown('引用已变化或当前无权查阅，请重新检索。')])
  }
  if (!resolved.formal) return
  const q = normalize(question)
  const targets = resolved.result.filter((r) =>
    r.rule.editions.some(
      (e) =>
        e.decision === 'approved' && q.includes(e.topic) && (e.scope === '全团队' || q.includes(e.scope)),
    ),
  )
  const groups = new Map<string, Basis[]>()
  const findings: PolicyFinding[] = []
  const scopes = resolved.result.flatMap((r) =>
    r.rule.editions.filter((e) => e.decision === 'approved').map((e) => e.scope),
  )
  const pending = new Map<string, { rule: Rule; reason: PolicyIssue['reason'] }>()
  const report = (rule: Rule, reason: PolicyIssue['reason']) =>
    pending.set(rule.local.id + '/' + rule.rule.doc, { rule, reason })
  for (const r of targets) {
    try {
      const b = currentBasis(store, r)
      if (
        !b ||
        !q.includes(b.edition.topic) ||
        (b.edition.scope !== '全团队' && !q.includes(b.edition.scope))
      )
        continue
      const key = JSON.stringify([b.edition.topic, b.edition.scope])
      groups.set(key, [...(groups.get(key) || []), b])
    } catch {
      findings.push(unknown('无法定位已批准的原文，请负责人检查。'))
      report(r, 'missing')
    }
  }
  if (!groups.size && !findings.length) {
    const expired = targets.find((r) =>
      r.rule.editions.some((e) => e.decision === 'approved' && e.until <= Date.now()),
    )
    findings.push(
      unknown(expired ? '仅有过期制度，不能作为现行依据。' : '没有匹配的生效制度，请补充主题和适用范围。'),
    )
    const responsible =
      expired ||
      targets[0] ||
      resolved.result.find((r) => r.rule.editions.some((e) => q.includes(e.topic))) ||
      resolved.fallback
    if (responsible) recordIssue(store, responsible, question, expired ? 'expired' : 'missing')
  }
  const missing = missingCoverage(q, targets, [...groups.values()].flat())
  for (const { rule, reason } of missing.values()) {
    findings.push(
      unknown(
        reason === 'expired' ? '部分条款已经过期，不能作为现行依据。' : '部分适用范围没有匹配的生效制度。',
      ),
    )
    report(rule, reason)
  }
  const lines = sentences(answer)
  const unassigned = new Set(lines)
  for (const group of groups.values()) {
    const available = group.filter((b) => cited(b, origins))
    if (new Set(group.map(fingerprintRule)).size > 1) {
      findings.push(
        unknown(
          '同一适用范围存在相互冲突的现行制度，请负责人消除冲突。',
          available.map((b) => b.citation),
        ),
      )
      for (const b of group) report(b, 'conflict')
      continue
    }
    if (!available.length) {
      findings.push(unknown('未引用适用的现行版本和段落，不能核验。'))
      report(group[0], 'incomplete')
      continue
    }
    const b = available[0]
    const relevant =
      groups.size === 1 && !missing.size
        ? lines
        : lines.filter(
            (a) =>
              a.includes(b.edition.topic) && (b.edition.scope === '全团队' || a.includes(b.edition.scope)),
          )
    const checks = relevant.length
      ? relevant.map((a) => compare(b, question, a, scopes))
      : [unknown('缺少可与原文逐项比对的结论。', [b.citation])]
    for (const line of relevant) unassigned.delete(line)
    findings.push(...checks)
    if (checks.some((c) => c.status !== 'verified'))
      report(b, checks.some((c) => c.status === 'error') ? 'mismatch' : 'incomplete')
  }
  if (groups.size > 1 && unassigned.size && findings.every((f) => f.status === 'verified')) {
    findings.push(unknown('回答还包含未与适用制度逐项对应的内容，请拆分后复核。'))
    for (const group of groups.values()) report(group[0], 'incomplete')
  }
  for (const { rule, reason } of pending.values()) recordIssue(store, rule, question, reason)
  return outcome(findings)
}
