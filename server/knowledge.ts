import type { DatabaseSync } from 'node:sqlite'
import { libraryScope, setLibraryPolicy } from './library-access.ts'
import { isLibrary, libraryGrant } from '../shared/knowledge.ts'
import { effectiveEdition, editionStatus } from '../shared/policy-doc.ts'
import { bindPolicySources, original, policyText } from './policy-doc-source.ts'
import type { Store } from './store.ts'
import { type Service, type Space, type Run, type Action, type Member } from '../shared/types.ts'
import type { DocumentMeta, Excerpt, Endpoint, ResourceFile } from '../shared/web.ts'
import { allow, check, number, required, text, uid } from './core.ts'
import { beginExternal, endExternal } from './usage.ts'
import { beginEgress, projectQuestion, type Delivery } from './egress.ts'
import { authorization, smallJson, type Identity } from './registry.ts'

export function library(name: string, description: string, remote?: { id: string }) {
  const id = uid(),
    type = remote ? 'ragflow' : 'knowledge'
  const cap = {
    id: 'search-' + id,
    name: '检索相关片段',
    kind: 'resource' as const,
    desc: '按用户问题查找相关段落并附文档名称',
  }
  const service: Service = {
    id,
    name,
    description,
    type,
    source: remote?.id || id,
    enabled: true,
    capabilities: [cap],
    allowed: remote ? [] : [cap.id],
    at: Date.now(),
    documents: remote ? undefined : [],
  }
  return service
}
const words = (str: string) => {
  const out: string[] = []
  const pieces =
    str
      .normalize('NFKC')
      .toLowerCase()
      .match(/\p{Script=Han}+|(?:(?!\p{Script=Han})[\p{L}\p{N}])+/gu) || []
  for (const p of pieces) {
    if (!/^\p{Script=Han}/u.test(p)) out.push(p.slice(0, 64))
    else {
      const chars = Array.from(p)
      for (let i = 0; i < chars.length; i++) {
        if (i > 0) out.push(chars[i - 1] + chars[i])
        out.push(chars[i])
      }
    }
  }
  return out
}
export function splitText(content: string) {
  const result: string[] = []
  let at = 0
  while (at < content.length) {
    let end = Math.min(at + 600, content.length)
    if (end !== content.length) {
      const boundary = Math.max(content.lastIndexOf('\n', end - 1), content.lastIndexOf('。', end - 1))
      if (boundary > at + 320) end = boundary + 1
      if (/[\uD800-\uDBFF]/.test(content[end - 1])) end--
    }
    result.push(content.slice(at, end).trim())
    if (end === content.length) break
    at = end - 60
  }
  return result.filter(Boolean)
}
// Use only the attachment supplied for this turn. The temporary ranking never
// inserts personal files in the team's full-text index.
export function excerpt(file: ResourceFile, limit: number, question: string): ResourceFile {
  const body = file.text
  if (body.length <= limit) return file
  const name = file.name + '（节选）'
  const sample = () => {
    const size = Math.max(1, Math.floor((limit - 6) / 3))
    const start = Math.floor((body.length - size) / 2)
    return {
      name,
      text: [body.slice(0, size), body.slice(start, start + size), body.slice(-size)].join('\n…\n'),
    }
  }
  if (limit < 680) return sample()
  const query = new Set(
    words(question)
      .filter((w) => w.length > 1)
      .slice(0, 80),
  )
  if (!query.size) return sample()
  const table = /\.(xlsx|csv|tsv)$/i.test(file.name)
  const rows: string[] = []
  if (table) {
    let sheet = '',
      heading = ''
    for (const row of body.split('\n')) {
      if (!row.trim()) continue
      if (row.startsWith('【工作表 · ')) {
        sheet = row.trim() + '\n'
        heading = ''
        continue
      }
      if (!heading && row.length < Math.min(limit / 4, 180)) {
        heading = sheet + row
      }
      const label = heading && heading !== sheet + row ? heading : sheet.trim()
      if (row.length <= limit - 200) rows.push(label ? label + '\n' + row : row)
      else for (const part of splitText(row)) rows.push(label ? label + '\n' + part : part)
    }
  }
  const parts = table ? rows : splitText(body)
  if (!parts.length) return sample()
  const count = new Map<string, number>()
  const ranked = parts.map((part, i) => {
    const source = table ? part.slice(part.lastIndexOf('\n') + 1) : part
    const matches = [...new Set(words(source).filter((t) => query.has(t)))]
    for (const key of matches) count.set(key, (count.get(key) || 0) + 1)
    return { part, i, matches, score: 0 }
  })
  for (const row of ranked) {
    row.score = row.matches.reduce((sum, key) => {
      const frequency = count.get(key)!
      // An exact product code is a better anchor than a common two-character term.
      return frequency === parts.length
        ? sum
        : sum + Math.log(1 + parts.length / frequency) * (/\d/.test(key) ? 3 : 1)
    }, 0)
  }
  ranked.sort((a, b) => b.score - a.score || a.i - b.i)
  if (!ranked[0].score) return sample()
  const chosen: typeof ranked = []
  let left = limit
  for (const row of ranked) {
    const length = row.part.length + (chosen.length ? 3 : 0)
    if (row.score < ranked[0].score * 0.35 || left < 1) break
    if (length <= left) {
      chosen.push(row)
      left -= length
    }
  }
  if (!chosen.length) return sample()
  chosen.sort((a, b) => a.i - b.i)
  return { name, text: chosen.map((o) => o.part).join('\n…\n') }
}
export class Knowledge {
  db: DatabaseSync
  constructor(db: DatabaseSync) {
    this.db = db
    db.exec(
      "CREATE TABLE IF NOT EXISTS documents(team TEXT,service TEXT,doc TEXT,v INTEGER,body TEXT,meta TEXT,PRIMARY KEY(team,service,doc,v)); CREATE VIRTUAL TABLE IF NOT EXISTS passages USING fts5(team UNINDEXED, service UNINDEXED, doc UNINDEXED, label UNINDEXED, part UNINDEXED, body UNINDEXED, terms, tokenize='unicode61')",
    )
  }
  rebuild() {
    this.db.exec('DELETE FROM passages')
    const insert = this.db.prepare('INSERT INTO passages VALUES(?,?,?,?,?,?,?)')
    const latest = this.db
      .prepare(
        'SELECT * FROM documents d WHERE v=(SELECT MAX(v) FROM documents WHERE team=d.team AND service=d.service AND doc=d.doc)',
      )
      .all()
    for (const row of latest) {
      const doc = JSON.parse(String(row.meta)) as DocumentMeta
      splitText(String(row.body)).forEach((body, i) =>
        insert.run(
          row.team,
          row.service,
          row.doc,
          doc.name + ' v' + doc.v,
          i + 1,
          body,
          words(doc.name + ' ' + body).join(' '),
        ),
      )
    }
  }
  service(team: Space, id: string) {
    return required(
      team.services.find((s) => s.id === id && s.type === 'knowledge'),
      '知识库不存在',
    )
  }
  read(team: Space, me: Member, input: Action) {
    bindPolicySources(this, team)
    const s = required(team.services.find((s) => s.id === input.id && isLibrary(s)))
    const docs = libraryScope(team, s, [me.id], 'read')
    allow(!docs || docs.includes(input.doc), '这份文档未授权')
    const source = s.policy?.link ? original(s) : { team, service: s }
    const doc = required(source.service.documents?.find((d) => d.id === input.doc))
    const rule = source.service.policy?.policies?.find((p) => p.doc === doc.id)
    const canReview =
      !s.policy?.link &&
      (team.members.some((m) => m.id === me.id && m.role === 'owner') ||
        rule?.owner === me.id ||
        rule?.approver === me.id)
    const canOpen = (v: number) =>
      !rule ||
      canReview ||
      rule.editions.some((e) => e.v === v && e.decision === 'approved' && e.from <= Date.now())
    const v = number(input.v || doc.v, doc.v)
    allow(canOpen(v), '该版本未正式生效，仅负责人和审批人可查阅')
    allow(!rule || input.v !== undefined, '制度文档必须指定版本，不能作为无版本副本分发')
    const version = required(
      this.db
        .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
        .get(source.team.id, source.service.id, doc.id, v),
    )
    const versions = this.db
      .prepare('SELECT meta FROM documents WHERE team=? AND service=? AND doc=? ORDER BY v DESC')
      .all(source.team.id, source.service.id, doc.id)
      .map((r) => JSON.parse(String(r.meta)) as DocumentMeta)
      .filter((d) => canOpen(d.v))
      .map((d) => {
        const e = rule?.editions.filter((e) => e.v === d.v).at(-1)
        return rule ? { ...d, status: e ? editionStatus(rule, e) : '草稿' } : d
      })
    return { content: String(version.body), versions }
  }
  modify(team: Space, me: Member, input: Action) {
    allow(me.role === 'owner', '请联系管理员维护团队知识库')
    if (input.op === 'kb.create') {
      const name = policyText(input.name, 40)
      check(!team.services.some((s) => s.name === name), '已有同名资料')
      check(team.services.length < 64, '每个团队最多接入 64 项服务')
      const s = library(name, text(input.description || '团队知识库', 140))
      check(
        input.scope === undefined || input.scope === 'team' || input.scope === 'selected',
        '请选择知识库授权范围',
      )
      s.policy =
        input.scope === 'team'
          ? { scope: 'team', grants: [], revision: 0 }
          : { scope: 'selected', grants: [{ id: me.id, level: 'read' }], revision: 0 }
      if (input.formal === true) {
        check(['missing', 'unavailable'].includes(input.reason), '请说明自建制度库的原因')
        s.policy.formal = true
        s.policy.custody = {
          reason: input.reason,
          record: policyText(input.record, 80),
          by: me.id,
          at: Date.now(),
        }
      }
      team.services.unshift(s)
      return {
        action: '创建知识库',
        target: s.name,
        detail: s.policy.scope === 'team' ? '全团队可检索' : '仅创建人可读',
        result: s.id,
      }
    }
    if (input.op === 'kb.policy') {
      const s = required(team.services.find((b) => b.id === input.id))
      setLibraryPolicy(team, s, input)
      return {
        action: '更新知识库访问范围',
        target: s.name,
        detail: s.policy!.scope === 'team' ? '团队检索' : '指定 ' + s.policy!.grants.length + ' 位成员或岗位',
        result: s.id,
      }
    }
    const s = this.service(team, input.id)
    allow(!s.policy?.link, '跨团队原库仅限只读，请由原库负责人维护')
    allow(libraryGrant(s, me).level === 'read' && !libraryGrant(s, me).docs, '需要全库原文权限才能维护文档')
    check(!s.index?.active, '请先切回本地检索，修改后重新核对索引')
    const docs = s.documents!
    const old = input.doc ? required(docs.find((d) => d.id === input.doc)) : undefined
    if (old) check(old.v === input.v, '文档已更新，请刷新重试', 409)
    s.at = Math.max(s.at + 1, Date.now())
    const id = old?.id || uid()
    const dropIndex = () =>
      this.db.prepare('DELETE FROM passages WHERE team=? AND service=? AND doc=?').run(team.id, s.id, id)
    if (input.op === 'kb.remove') {
      const doc = required(old)
      dropIndex()
      this.db.prepare('DELETE FROM documents WHERE team=? AND service=? AND doc=?').run(team.id, s.id, id)
      for (const g of s.policy?.grants || []) if (g.docs) g.docs = g.docs.filter((d) => d !== id)
      s.documents = docs.filter((d) => d.id !== id)
      if (s.policy?.policies) s.policy.policies = s.policy.policies.filter((p) => p.doc !== id)
      return { action: '删除知识文档', target: s.name, detail: doc.name }
    }
    check(input.op === 'kb.save')
    const name = policyText(input.name, 120)
    check(!docs.some((d) => d.id !== id && d.name === name), '已有同名文档，请更新原文档或改名')
    check(old || docs.length < 200, '每个知识库最多 200 份文档')
    const content = policyText(input.content, 100000)
    const pending = s.policy?.policies?.find((p) => p.doc === id)?.editions.find((e) => !e.decision)
    if (pending) {
      pending.decision = 'withdrawn'
      pending.decided = Date.now()
      pending.reason = '文档已换版，原申请已撤回'
    }
    if (s.policy?.formal || input.formal === true) {
      check(s.policy, '请先配置知识库授权')
      if (!s.policy.custody) {
        check(
          ['missing', 'unavailable'].includes(input.reason),
          '请确认原库缺失或长期无法满足，并登记独立保管批准编号',
        )
        s.policy.custody = {
          reason: input.reason,
          record: policyText(input.record, 80),
          by: me.id,
          at: Date.now(),
        }
      }
      s.policy.policies ??= []
      if (!s.policy.policies.some((p) => p.doc === id))
        s.policy.policies.push({ doc: id, owner: me.id, approver: '', editions: [] })
    }
    const parts = splitText(content)
    const v = (old?.v || 0) + 1
    const doc: DocumentMeta = {
      id,
      v,
      name,
      by: me.name,
      at: Date.now(),
      chars: content.length,
      chunks: parts.length,
    }
    this.db
      .prepare('INSERT INTO documents VALUES (?,?,?,?,?,?)')
      .run(team.id, s.id, id, v, content, JSON.stringify(doc))
    dropIndex()
    const insert = this.db.prepare('INSERT INTO passages VALUES(?,?,?,?,?,?,?)')
    parts.forEach((body, i) =>
      insert.run(team.id, s.id, id, name + ' v' + v, i + 1, body, words(name + ' ' + body).join(' ')),
    )
    s.documents = [doc, ...docs.filter((d) => d.id !== id)]
    return {
      action: old ? '更新知识文档' : '添加知识文档',
      target: s.name,
      detail: name + ' v' + v,
      result: id,
    }
  }
  search(team: Space, id: string, question: string, principals?: string[], at = Date.now()): Excerpt[] {
    bindPolicySources(this, team)
    const s = required(
      team.services.find((s) => s.id === id && isLibrary(s)),
      '知识库不存在',
    )
    allow(principals, '请提供知识库访问身份')
    let permitted = libraryScope(team, s, principals)
    const source = s.policy?.link ? original(s) : { team, service: s }
    const local = source.service
    check(!s.index?.active && (s.type === 'knowledge' || s.index), '当前知识库未使用本地索引')
    const all = words(text(question, 5000))
    const terms = [...new Set(all.filter((t) => t.length > 1))].slice(0, 60)
    const query = (terms.length ? terms : all.slice(0, 12)).map((t) => '"' + t + '"').join(' OR ')
    if (!query) return []
    const governed = local.policy?.policies || []
    const formal: Excerpt[] = []
    for (const p of governed) {
      if (permitted && !permitted.includes(p.doc)) continue
      const e = effectiveEdition(p, at)
      if (!e) continue
      const body = this.db
        .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
        .get(source.team.id, local.id, p.doc, e.v)
      check(body, '无法核实生效版本，请联系知识负责人')
      const paragraph = splitText(String(body.body))[e.part - 1]
      check(paragraph, '无法核实制度原文，请联系知识负责人')
      const termsInDoc = new Set(words([paragraph, e.meta.name, e.topic, e.scope].join(' ')))
      const matches = (terms.length ? terms : all).filter((w) => termsInDoc.has(w)).length
      if (!matches && !question.includes(e.topic)) continue
      const score = matches + (question.includes(e.topic) ? 20 : 0) + (question.includes(e.scope) ? 30 : 0)
      formal.push({
        origin: {
          library: id,
          doc: p.doc,
          version: e.v,
          part: String(e.part),
          topic: e.topic,
          scope: e.scope,
          ...(s.policy?.link ? { link: s.policy.link } : {}),
        },
        name:
          e.meta.name +
          ' v' +
          e.v +
          ' · 第 ' +
          e.part +
          ' 段 · ' +
          e.scope +
          (at < Date.now() - 1000 ? ' · 历史时点' : ' · 现行制度'),
        text: paragraph,
        score,
      })
    }
    if (governed.length)
      permitted = (permitted || local.documents!.map((d) => d.id)).filter(
        (id) => !governed.some((p) => p.doc === id),
      )
    formal.sort((a, b) => b.score - a.score)
    if (permitted && !permitted.length) return formal.slice(0, 4)
    const other = this.db
      .prepare(
        'SELECT doc,label,part,body,bm25(passages) AS score FROM passages WHERE team=? AND service=? AND passages MATCH ? ' +
          (permitted ? ' AND doc IN (SELECT value FROM json_each(?)) ' : '') +
          ' ORDER BY score LIMIT 4',
      )
      .all(source.team.id, local.id, query, ...(permitted ? [JSON.stringify(permitted)] : []))
      .map((row) => ({
        origin: {
          library: s.id,
          doc: String(row.doc),
          part: String(row.part),
          version: required(local.documents?.find((d) => d.id === row.doc)).v,
          ...(s.policy?.link ? { link: s.policy.link } : {}),
        },
        name: String(row.label) + ' · 第 ' + String(row.part) + ' 段',
        text: String(row.body),
        score: -Number(row.score),
      }))
    return [...formal, ...other].slice(0, 4)
  }
}
export async function retrieve(
  ep: Endpoint,
  actor: Identity,
  question: string,
  signal: AbortSignal,
  library?: Service,
  filter?: string[],
  beforeSend?: () => Promise<void>,
  delivery?: Delivery,
): Promise<Excerpt[]> {
  allow(actor.team === ep.team)
  check(ep.kind === 'ragflow' && ep.datasets?.length, '知识库未登记')
  const query = text(question, 5000)
  const auth = await authorization(ep, actor, signal)
  await beforeSend?.()
  signal.throwIfAborted()
  delivery?.dispatch()
  const res = await fetch(ep.url.replace(/\/$/, '') + '/api/v1/retrieval', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': 'application/json', ...auth },
    body: JSON.stringify({
      dataset_ids: ep.datasets,
      ...(filter ? { document_ids: filter } : {}),
      question: query,
      page_size: 4,
      page: 1,
      highlight: false,
    }),
  })
  const body = await smallJson(res)
  check(body.code === 0 && Array.isArray(body.data?.chunks), '知识库检索未成功，请检查数据集权限', 502)
  delivery?.confirmed()
  const names = new Map<string, string>()
  if (Array.isArray(body.data?.doc_aggs))
    for (const doc of body.data.doc_aggs) {
      if (typeof doc?.doc_id === 'string' && typeof doc.doc_name === 'string')
        names.set(doc.doc_id, doc.doc_name)
    }
  return body.data.chunks.slice(0, 4).map((c: any) => {
    allow(!c.dataset_id || ep.datasets!.includes(c.dataset_id), '知识库返回了授权范围以外的数据集')
    const remoteDoc = String(c.document_id || c.doc_id || '')
    const part = String(c.id || c.chunk_id || '')
    allow(
      (!filter || filter.includes(remoteDoc)) &&
        (!library?.index?.active || ep.datasets!.includes(c.dataset_id)),
      '知识库返回了未授权文档',
    )
    const entry = library?.index?.active
      ? library.index.documents.find((d) => d.remote === remoteDoc && d.dataset === c.dataset_id)
      : undefined
    allow(!library?.index?.active || entry, '索引已变更，请重新核对文档')
    const origin = library
      ? entry
        ? { library: library.id, doc: entry.id, version: entry.v, part }
        : {
            library: library.id,
            doc: remoteDoc || undefined,
            part,
            external: library.source + '@' + library.at,
          }
      : undefined
    return {
      origin,
      name: text(
        String(
          c.document_name || c.document_keyword || c.docnm_kwd || names.get(c.document_id) || '知识文档',
        ).slice(0, 120),
        120,
      ),
      text: text(String(c.content || '').slice(0, 800), 800),
      score: Number(c.similarity) || 0,
    }
  })
}

// All callers enter here with a server-constructed identity. A staff delegation
// intersects both principals before retrieval and again before returning content.
export async function searchLibrary(
  store: Store,
  team: Space,
  service: Service,
  actor: Identity,
  principals: string[],
  question: string,
  signal: AbortSignal,
  direct = false,
  request?: { run?: Run; check: () => void; original?: string; step?: string },
) {
  allow(principals.includes(actor.user) && actor.team === team.id)
  signal.throwIfAborted()
  team = bindPolicySources(store, store.space(actor.user, team.id).team)
  const fresh = required(team.services.find((s) => s.id === service.id))
  allow(
    fresh.at === service.at &&
      fresh.policy?.revision === service.policy?.revision &&
      JSON.stringify(fresh.index) === JSON.stringify(service.index),
    '检索前授权或资料已变化，请重新查询',
  )
  service = fresh
  const action = direct ? 'direct' : 'search'
  const docs = libraryScope(team, service, principals, action)
  const index = service.index
  if (index ? !index.active : service.type === 'knowledge')
    return store.knowledge.search(team, service.id, question, principals)
  const ep = required(store.registry.get(team.id, index?.source || service.source), '知识库连接已失效')
  const filter = index?.documents.filter((d) => !docs || docs.includes(d.id)).map((d) => d.remote)
  if (index) allow(ep.at === index.at && filter?.length, '索引连接已变化，请重新核对')
  else allow(!docs, '当前连接不能限定文档，请先同步索引')
  const outbound = beginEgress(store, team, {
    target: ep.id,
    owner: principals[0],
    actor,
    agent: actor.invocation?.agent,
    service: service.id,
    run: request?.run,
    step: request?.step,
    kind: 'search',
    fields: [
      ...(direct ? ['direct' as const] : []),
      ...(actor.authority || request?.run?.staffCase ? ['staff' as const] : []),
      ...(actor.authority?.lane === 'personal' || (request?.run?.staffCase && actor.user !== principals[0])
        ? ['personal' as const]
        : []),
    ],
    content: question,
  })
  // An interactive lookup has no model run. Give it its own billing identity
  // without manufacturing a successful assistant task or copying the question.
  const meter: Run = request?.run ?? {
    id: uid(),
    at: Date.now(),
    user: actor.user,
    by: '',
    agentId: '',
    agent: '知识检索',
    v: null,
    rev: 0,
    model: '',
    skills: [],
    mcp: [],
    ms: 0,
    tokens: 0,
    status: 'running',
  }
  let call: string | undefined,
    completed = false,
    sent = false
  const guard = () => {
    request?.check()
    outbound.permit()
    signal.throwIfAborted()
    const state = store.space(principals[0], team.id).team
    const current = required(state.services.find((s) => s.id === service.id))
    libraryScope(state, current, principals, action)
    allow(
      current.at === service.at &&
        current.policy?.revision === service.policy?.revision &&
        JSON.stringify(current.index) === JSON.stringify(index) &&
        store.registry.get(team.id, ep.id)?.at === ep.at,
      '检索期间授权或索引已变化，请重新查询',
    )
  }
  try {
    let projected = ''
    outbound.permit((rule) => {
      projected = projectQuestion(
        rule?.fields.includes('orderId') ? (request?.original ?? question) : question,
        rule,
      )
    })
    const hits = await retrieve(
      ep,
      actor,
      projected,
      signal,
      service,
      filter,
      async () => {
        guard()
        call = beginExternal(store, team, meter, { kind: 'knowledge', service: service.id })
        if (store.control) await store.control.flush()
      },
      {
        dispatch() {
          guard()
          outbound.delivery.dispatch()
          sent = true
        },
        confirmed: outbound.delivery.confirmed,
      },
    )
    guard()
    if (index) {
      // The remote index ranks passages only. Never release text absent from the authorised local document.
      for (const hit of hits) {
        const origin = required(hit.origin)
        const doc = required(service.documents?.find((d) => d.id === origin.doc && d.v === origin.version))
        const row = required(
          store.db
            .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
            .get(team.id, service.id, doc.id, doc.v),
        )
        allow(
          normalized(String(row.body)).includes(normalized(hit.text)),
          '检索原文与已核对版本不一致，请切回本地或重新同步',
        )
        hit.name = doc.name + ' v' + doc.v
      }
    }
    completed = true
    return hits
  } finally {
    outbound.finish(call)
    if (call)
      endExternal(store, team, meter, call, {
        status: completed ? 'done' : signal.aborted ? 'cancelled' : 'error',
        units: sent ? 1 : 0,
      })
  }
}
export const normalized = (s: string) => s.normalize('NFC').replace(/\s+/gu, '')
