import type { DatabaseSync } from 'node:sqlite'
import { libraryScope, setLibraryPolicy } from './library-access.ts'
import { editFolder, folderOf, batchDocuments } from './documents.ts'
import { isLibrary, libraryGrant, searchableDocument } from '@mira/domain/knowledge'
import { effectiveEdition, editionStatus } from '@mira/domain/policy-doc'
import { bindPolicySources, original, policyText } from './policy-doc-source.ts'
import type { Store } from '../../infrastructure/storage/store.ts'
import type { Service } from '@mira/contracts/mcp'
import type { Space, Run, Action } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import type { DocumentMeta, Excerpt } from '@mira/contracts/knowledge'
import { retrieve } from './providers.ts'
export { retrieve } from './providers.ts'
import { words, splitText, searchSubject, relevantPassages } from './local-retrieval.ts'
export { splitText, excerpt } from './local-retrieval.ts'
import { allow, check, number, required, text, uid, digest } from '../../domain/core.ts'
import { beginExternal, endExternal } from '../billing/public.ts'
import { beginEgress, projectQuestion, type Identity } from '../connections/public.ts'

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
    allow(
      !doc.archivedAt || (!s.homeTeam && !s.policy?.link && me.role === 'owner' && !docs),
      '文档已移入回收站',
    )
    const rule = source.service.policy?.policies?.find((p) => p.doc === doc.id)
    const canReview =
      !s.homeTeam &&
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
        .get(s.homeTeam || source.team.id, source.service.id, doc.id, v),
    )
    const versions = this.db
      .prepare('SELECT meta FROM documents WHERE team=? AND service=? AND doc=? ORDER BY v DESC')
      .all(s.homeTeam || source.team.id, source.service.id, doc.id)
      .map((r) => JSON.parse(String(r.meta)) as DocumentMeta)
      .filter((d) => canOpen(d.v))
      .map((d) => {
        const e = rule?.editions.filter((e) => e.v === d.v).at(-1)
        return rule ? { ...d, status: e ? editionStatus(rule, e) : '草稿' } : d
      })
    return { content: String(version.body), versions, parts: splitText(String(version.body)) }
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
    allow(
      !s.homeTeam && !s.policy?.link && !s.policy?.retired && !s.conflict,
      '跨团队原库仅限只读，请由原库负责人维护',
    )
    allow(libraryGrant(s, me).level === 'read' && !libraryGrant(s, me).docs, '需要全库原文权限才能维护文档')
    if (input.op === 'kb.folder') return editFolder(s, input)
    if (input.op === 'kb.documents')
      return batchDocuments(this.db, team, s, input, (doc, content) => {
        this.db
          .prepare('DELETE FROM passages WHERE team=? AND service=? AND doc=?')
          .run(team.id, s.id, doc.id)
        const insert = this.db.prepare('INSERT INTO passages VALUES(?,?,?,?,?,?,?)')
        const parts = splitText(content)
        parts.forEach((part, i) =>
          insert.run(
            team.id,
            s.id,
            doc.id,
            doc.name + ' v' + doc.v,
            i + 1,
            part,
            words(doc.name + ' ' + part).join(' '),
          ),
        )
        doc.chunks = parts.length
      })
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
      check(!s.copies?.some((c) => c.doc === doc.id), '此文档仍有 RAGFlow 索引副本，请先在权限与设置中清理')
      dropIndex()
      this.db.prepare('DELETE FROM documents WHERE team=? AND service=? AND doc=?').run(team.id, s.id, id)
      for (const g of [...(s.policy?.grants || []), ...(s.policy?.shares || [])])
        if (g.docs) g.docs = g.docs.filter((d) => d !== id)
      s.documents = docs.filter((d) => d.id !== id)
      if (s.policy?.policies) s.policy.policies = s.policy.policies.filter((p) => p.doc !== id)
      return { action: '删除知识文档', target: s.name, detail: doc.name, result: undefined }
    }
    check(input.op === 'kb.save')
    check(!old?.archivedAt, '请先从回收站恢复文档')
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
      folder: input.folder !== undefined ? folderOf(s, input.folder) : old?.folder,
      tags: old?.tags,
      disabled: old?.disabled,
      format: /\.[a-z0-9]{1,8}$/i.test(name) ? name.split('.').at(-1)?.toLowerCase() : 'txt',
      digest: digest(content),
      bytes: Buffer.byteLength(content),
      originalStored: input.upload !== undefined,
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
    const all = words(searchSubject(text(question, 5000)))
    const terms = [...new Set(all.filter((t) => t.length > 1))].slice(0, 60)
    const query = (terms.length ? terms : all.slice(0, 12)).map((t) => '"' + t + '"').join(' OR ')
    if (!query) return []
    const visible = (local.documents || [])
      .filter((d) => searchableDocument(d) && (!permitted || permitted.includes(d.id)))
      .map((d) => d.id)
    if (!visible.length) return []
    permitted = visible
    const governed = local.policy?.policies || []
    const formal: Excerpt[] = []
    for (const p of governed) {
      if (permitted && !permitted.includes(p.doc)) continue
      const e = effectiveEdition(p, at)
      if (!e) continue
      const body = this.db
        .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
        .get(s.homeTeam || source.team.id, local.id, p.doc, e.v)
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
    if (formal.length >= 4 || (permitted && !permitted.length)) return formal.slice(0, 4)
    const candidates = this.db
      .prepare(
        'SELECT doc,label,part,body,terms,bm25(passages) AS score FROM passages WHERE team=? AND service=? AND passages MATCH ? ' +
          (permitted ? ' AND doc IN (SELECT value FROM json_each(?)) ' : '') +
          ' ORDER BY score, rowid LIMIT 16',
      )
      .all(s.homeTeam || source.team.id, local.id, query, ...(permitted ? [JSON.stringify(permitted)] : []))
    const other = relevantPassages(candidates, terms)
      .slice(0, 4 - formal.length)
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
    return [...formal, ...other]
  }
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
  request?: {
    run?: Run
    check: () => void
    original?: string
    step?: string
    references?: (items: unknown[]) => void
  },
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
  const platform = store.enterprise
  const projectedService = platform?.service(team.id, actor.user)
  if (platform)
    allow(
      projectedService &&
        projectedService.id === service.id &&
        projectedService.at === service.at &&
        projectedService.source === service.source &&
        !index,
      '企业知识库授权已变化，请重新查询。',
    )
  const ep = platform
    ? undefined
    : required(
        store.registry.get(service.homeTeam || team.id, index?.source || service.source),
        '知识库连接已失效',
      )
  const filter = index?.documents
    .filter(
      (d) =>
        (!docs || docs.includes(d.id)) &&
        service.documents?.some((meta) => meta.id === d.id && meta.v === d.v && searchableDocument(meta)),
    )
    .map((d) => d.remote)
  if (index && !filter?.length) return []
  if (index) allow(ep?.at === index.at && filter?.length, '索引连接已变化，请重新核对')
  else allow(!docs, '当前连接不能限定文档，请先同步索引')
  const outbound = beginEgress(store, team, {
    target: ep?.id ?? service.source,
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
        (ep
          ? store.registry.get(service.homeTeam || team.id, ep.id)?.at === ep.at
          : current.source === service.source),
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
    const beforeSend = async () => {
      guard()
      call = beginExternal(store, team, meter, { kind: 'knowledge', service: service.id })
      if (store.control) await store.control.flush()
    }
    const delivery = {
      dispatch() {
        guard()
        outbound.delivery.dispatch()
        sent = true
      },
      confirmed: outbound.delivery.confirmed,
    }
    let hits: Excerpt[]
    if (platform) {
      const scope = platform.view(team.id, actor.user)
      allow(scope.enabled, '该账号没有企业知识库权限。')
      await beforeSend()
      const result = await platform.call(
        team.id,
        actor.user,
        scope.scope,
        'knowledge/search',
        { query: projected, expectedRevision: service.at },
        signal,
        () => {
          guard()
          return false
        },
        delivery.dispatch,
      )
      delivery.confirmed()
      check('items' in result && Array.isArray(result.items), '知识库返回格式有误。', 502)
      await platform.prepare(team.id, actor.user, signal)
      guard()
      request?.references?.(result.items)
      hits = result.items.map((row) => ({
        origin: {
          library: service.id,
          doc: row.documentId,
          part: row.chunkId,
          external: service.source + '@' + service.at,
        },
        name: text(String(row.title || '知识文档').slice(0, 120), 120),
        text: text(String(row.text).slice(0, 800), 800),
        score: row.score,
      }))
    } else {
      hits = await retrieve(required(ep), actor, projected, signal, service, filter, beforeSend, delivery)
    }
    guard()
    if (index) {
      // The remote index ranks passages only. Never release text absent from the authorised local document.
      for (const hit of hits) {
        const origin = required(hit.origin)
        const doc = required(service.documents?.find((d) => d.id === origin.doc && d.v === origin.version))
        const row = required(
          store.db
            .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
            .get(service.homeTeam || team.id, service.id, doc.id, doc.v),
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
