import type { DatabaseSync } from 'node:sqlite'
import { libraryScope, setLibraryPolicy } from './library-access.ts'
import { isLibrary, libraryGrant } from '../shared/knowledge.ts'
import type { Store } from './store.ts'
import { type Service, type Space, type Action, type Member } from '../shared/types.ts'
import type { DocumentMeta, Excerpt, Endpoint, ResourceFile } from '../shared/web.ts'
import { allow, check, number, required, text, uid } from './core.ts'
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
function splitText(content: string) {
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
    const s = required(team.services.find((s) => s.id === input.id && isLibrary(s)))
    const docs = libraryScope(team, s, [me.id], 'read')
    allow(!docs || docs.includes(input.doc), '这份文档未授权')
    const doc = required(s.documents?.find((d) => d.id === input.doc))
    const v = number(input.v || doc.v, doc.v)
    const version = required(
      this.db
        .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
        .get(team.id, s.id, doc.id, v),
    )
    const versions = this.db
      .prepare('SELECT meta FROM documents WHERE team=? AND service=? AND doc=? ORDER BY v DESC')
      .all(team.id, s.id, doc.id)
      .map((r) => JSON.parse(String(r.meta)) as DocumentMeta)
    return { content: String(version.body), versions }
  }
  modify(team: Space, me: Member, input: Action) {
    allow(me.role === 'owner', '请联系管理员维护团队知识库')
    if (input.op === 'kb.create') {
      const name = text(input.name, 40)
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
      return { action: '删除知识文档', target: s.name, detail: doc.name }
    }
    check(input.op === 'kb.save')
    const name = text(input.name, 120)
    check(!docs.some((d) => d.id !== id && d.name === name), '已有同名文档，请更新原文档或改名')
    check(old || docs.length < 200, '每个知识库最多 200 份文档')
    const content = text(input.content, 100000)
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
  search(team: Space, id: string, question: string, principals?: string[]): Excerpt[] {
    const s = required(
      team.services.find((s) => s.id === id && isLibrary(s)),
      '知识库不存在',
    )
    allow(principals, '请提供知识库访问身份')
    const permitted = libraryScope(team, s, principals)
    check(!s.index?.active && (s.type === 'knowledge' || s.index), '当前知识库未使用本地索引')
    const all = words(text(question, 5000))
    const terms = [...new Set(all.filter((t) => t.length > 1))].slice(0, 60)
    const query = (terms.length ? terms : all.slice(0, 12)).map((t) => '"' + t + '"').join(' OR ')
    if (!query) return []
    return this.db
      .prepare(
        'SELECT doc,label,part,body,bm25(passages) AS score FROM passages WHERE team=? AND service=? AND passages MATCH ? ' +
          (permitted ? ' AND doc IN (SELECT value FROM json_each(?)) ' : '') +
          ' ORDER BY score LIMIT 4',
      )
      .all(team.id, id, query, ...(permitted ? [JSON.stringify(permitted)] : []))
      .map((row) => ({
        origin: {
          library: s.id,
          doc: String(row.doc),
          part: String(row.part),
          version: required(s.documents?.find((d) => d.id === row.doc)).v,
        },
        name: String(row.label) + ' · 第 ' + String(row.part) + ' 段',
        text: String(row.body),
        score: -Number(row.score),
      }))
  }
}
export async function retrieve(
  ep: Endpoint,
  actor: Identity,
  question: string,
  signal: AbortSignal,
  library?: Service,
  filter?: string[],
): Promise<Excerpt[]> {
  allow(actor.team === ep.team)
  check(ep.kind === 'ragflow' && ep.datasets?.length, '知识库未登记')
  const res = await fetch(ep.url.replace(/\/$/, '') + '/api/v1/retrieval', {
    method: 'POST',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': 'application/json', ...(await authorization(ep, actor, signal)) },
    body: JSON.stringify({
      dataset_ids: ep.datasets,
      ...(filter ? { document_ids: filter } : {}),
      question: text(question, 5000),
      page_size: 4,
      page: 1,
      highlight: false,
    }),
  })
  const body = await smallJson(res)
  check(body.code === 0 && Array.isArray(body.data?.chunks), '知识库检索未成功，请检查数据集权限', 502)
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
) {
  allow(principals.includes(actor.user) && actor.team === team.id)
  const action = direct ? 'direct' : 'search'
  const docs = libraryScope(team, service, principals, action)
  const index = service.index
  if (index ? !index.active : service.type === 'knowledge')
    return store.knowledge.search(team, service.id, question, principals)
  const ep = required(store.registry.get(team.id, index?.source || service.source), '知识库连接已失效')
  const filter = index?.documents.filter((d) => !docs || docs.includes(d.id)).map((d) => d.remote)
  if (index) allow(ep.at === index.at && filter?.length, '索引连接已变化，请重新核对')
  else allow(!docs, '当前连接不能限定文档，请先同步索引')
  const hits = await retrieve(ep, actor, question, signal, service, filter)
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
  return hits
}
export const normalized = (s: string) => s.normalize('NFC').replace(/\s+/gu, '')
