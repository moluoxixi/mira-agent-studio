import { knowledgeQueries } from './repository.generated.ts'
import { requireLibraryAdmin } from './platform-library.ts'
import type { Action, Space } from '@mira/domain/types'
import type { Service } from '@mira/contracts/mcp'
import type { Endpoint } from '@mira/domain/web'
import type { IndexBinding } from '@mira/contracts/knowledge'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { allow, check, required, text } from '@mira/runner/guards'
import { ragflowData } from './ragflow-data.ts'
import { searchableDocument } from '@mira/domain/knowledge'
import { libraryScope } from '../library-access/public.ts'
import { normalized } from './knowledge.ts'

type IndexedDocument = { dataset: string; remote: string; name: string; body: string }
// Only activate an index after comparing the extracted text of every document.
// Older managed versions are excluded here and on every retrieval.
async function snapshot(ep: Endpoint, signal: AbortSignal, service: Service, guard: () => void) {
  const remote = await ragflowData(ep, signal, guard)
  const all = await remote.documents()
  let selected = all
  if (ep.allowIndexing) {
    check(service.type === 'knowledge' && service.documents?.length, '专用索引必须从 Mira 自建知识库准备')
    selected = service.documents.filter(searchableDocument).map((doc) => {
      const copy = required(
        service.copies?.find(
          (c) =>
            c.source === ep.id &&
            c.doc === doc.id &&
            c.v === doc.v &&
            c.state === 'ready' &&
            c.sourceAt === ep.at,
        ),
        '请先为全部当前文档准备并核对索引',
      )
      return required(
        all.find((d) => d.id === copy.remote),
        '部分索引已丢失，请重新核对',
      )
    })
  }
  check(selected.length <= 200, '每库最多同步 200 份文档')
  const rows: IndexedDocument[] = []
  for (const doc of selected) {
    check(doc.state === 'ready', '文档尚未建立索引，请完成解析后再切换')
    const chunks = await remote.chunks(doc.id)
    const body = text(chunks.map((c) => c.content).join('\n'), 100000)
    rows.push({ dataset: remote.dataset, remote: doc.id, name: doc.name, body })
  }
  check(rows.length, '远程索引为空')
  return rows
}

function verify(team: Space, x: Action, user: string) {
  const s = required(team.services.find((s) => s.id === x.id))
  allow(
    s.type !== 'external' && !s.policy?.link && !s.policy?.formal && !s.policy?.policies?.length,
    '原库只读，正式制度须按生效版本检索，不能切换索引',
  )
  const me = required(team.members.find((m) => m.id === user))
  allow(me.role === 'owner' && !libraryScope(team, s, [user], 'read'), '需要全库原文和管理权限')
  check(
    s.at === x.at && (s.policy?.revision || 0) === x.revision && (s.index?.at || 0) === x.indexAt,
    '文档或授权已改变，请重新打开',
    409,
  )
  return { s, me }
}

async function prepare(store: Workspace, team: Space, s: Service, x: Action, confirm: () => void) {
  const active = x.backend === 'ragflow'
  check(active || x.backend === 'local')
  if (!active && s.type === 'knowledge') return
  const source = s.type === 'ragflow' ? s.source : text(x.source)
  const ep = required(store.registry.get(team.id, source), '请选择有效的 RAGFlow 连接')
  check(ep.datasets?.length === 1, '请选择只包含一个数据集的连接')
  const rows = await snapshot(ep, AbortSignal.timeout(60000), s, () => {
    confirm()
    allow(store.registry.get(team.id, source)?.at === ep.at, '索引连接已变更')
  })
  return { ep, rows }
}

export async function switchIndex(store: Workspace, user: string, x: Action, confirm: () => void) {
  const original = store.space(user, x.team).team
  requireLibraryAdmin(store, original, user, x.id)
  const current = verify(original, x, user).s
  check(x.confirmed === true, '请确认切换范围')
  const data = await prepare(store, original, current, x, () => {
    confirm()
    const fresh = store.space(user, x.team).team
    requireLibraryAdmin(store, fresh, user, x.id)
    const now = verify(fresh, x, user).s
    check(JSON.stringify(now.copies) === JSON.stringify(current.copies), '索引正在变化，请稍后重试', 409)
  })
  return store.atomic(() => {
    confirm()
    const team = store.space(user, x.team).team
    requireLibraryAdmin(store, team, user, x.id)
    const { s, me } = verify(team, x, user)
    check(
      JSON.stringify(current.index) === JSON.stringify(s.index) &&
        JSON.stringify(current.copies) === JSON.stringify(s.copies),
      '另一个管理员刚切换过检索方式，请刷新',
      409,
    )
    const active = x.backend === 'ragflow'
    if (data) {
      const { ep, rows } = data
      allow(store.registry.get(team.id, ep.id)?.at === ep.at, '连接已更新，请重新核对')
      const mapping: IndexBinding['documents'] = []
      // An empty logical library can import a verified snapshot explicitly. Later
      // transitions compare the whole document set and never overwrite local edits.
      if (!s.documents?.length) {
        allow(x.importEmpty === true, '此库尚无本地文档，请明确确认导入远程片段')
        s.documents = []
        const mirror: Service = { ...s, type: 'knowledge', index: undefined }
        const temp = { ...team, services: [mirror] }
        for (const row of rows) {
          store.knowledge.modify(temp, me, { op: 'kb.save', id: s.id, name: row.name, content: row.body })
        }
        s.documents = mirror.documents
        // An explicitly imported snapshot becomes the managed source. From
        // here on changing the search engine must never overwrite its originals.
        s.type = 'knowledge'
      }
      const docs = ep.allowIndexing ? required(s.documents).filter(searchableDocument) : required(s.documents)
      check(docs.length === rows.length, '两侧文档数量不一致，保留原检索方式')
      for (const doc of docs) {
        const local = required(
          knowledgeQueries(store.db).getDocumentsBodyByTeamServiceDoc({
            team: team.id,
            service: s.id,
            doc: doc.id,
            v: doc.v,
          }),
        )
        const target = ep.allowIndexing
          ? s.copies?.find(
              (c) => c.source === ep.id && c.doc === doc.id && c.v === doc.v && c.state === 'ready',
            )?.remote
          : undefined
        const matches = rows.filter(
          (r) =>
            (!target || r.remote === target) &&
            normalized(r.body) === normalized(String(local.body)) &&
            !mapping.some((m) => m.remote === r.remote),
        )
        const row = matches.length === 1 ? matches[0] : matches.find((r) => r.name === doc.name)
        check(row, '未能核对文档“' + doc.name + '”，请检查索引内容和版本')
        mapping.push({ id: doc.id, v: doc.v, remote: row.remote, dataset: row.dataset })
      }
      s.index = { source: ep.id, at: ep.at, active, documents: mapping }
    } else if (s.index) s.index.active = false
    s.at = Math.max(Date.now(), s.at + 1)
    store.write(team)
    store.audit(team.id, {
      at: Date.now(),
      by: me.name,
      action: '切换知识检索',
      target: s.name,
      detail: (active ? 'RAGFlow' : '本地') + ' · ' + s.documents?.length + ' 份',
    })
    return { count: s.documents?.length, backend: x.backend }
  })
}
