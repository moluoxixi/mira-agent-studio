import type { Action, Service, Space } from '../shared/types.ts'
import type { Endpoint } from '../shared/web.ts'
import type { IndexBinding } from '../shared/knowledge.ts'
import type { Store } from './store.ts'
import { allow, check, required, text } from './core.ts'
import { authorization, smallJson } from './registry.ts'
import { libraryScope } from './library-access.ts'
import { normalized } from './knowledge.ts'

type IndexedDocument = { dataset: string; remote: string; name: string; body: string }
const segment = (key: string) => {
  check(/^[a-zA-Z0-9_-]{1,128}$/.test(key), '索引标识格式无效')
  return key
}

// Pull only from a team-managed, fixed-credential source. Personal upstream
// credentials must not turn into a persistent team-wide copy.
async function snapshot(ep: Endpoint, signal: AbortSignal) {
  allow(
    ep.kind === 'ragflow' && ep.datasets?.length && !ep.target,
    '请选择已登记的团队 RAGFlow 数据集，个人连接不能复制到团队',
  )
  const headers = await authorization(ep, undefined, signal)
  async function page(path: string, field: 'docs' | 'chunks', limit: number) {
    const objects: any[] = []
    for (let p = 1; p <= Math.ceil(limit / 50) + 1; p++) {
      const r = await fetch(
        ep.url.replace(/\/$/, '') + '/api/v1/datasets/' + path + '?page=' + p + '&page_size=50',
        { headers, signal, redirect: 'error' },
      )
      const result = await smallJson(r)
      const entries = result.data?.[field]
      check(
        result.code === 0 && Array.isArray(entries),
        '读取 RAGFlow 索引失败，请确认连接具有文档和片段读取权限',
        502,
      )
      objects.push(...entries)
      check(objects.length <= limit, '同步规模超过上限，请拆分数据集')
      if (objects.length === Number(result.data.total) || entries.length < 50) {
        check(
          result.data.total == null || objects.length === Number(result.data.total),
          '索引不完整，请稍后重试',
        )
        return objects
      }
    }
    check(false, '索引分页未结束')
  }
  const rows: IndexedDocument[] = []
  for (const dataset of ep.datasets) {
    const path = segment(dataset) + '/documents'
    for (const doc of await page(path, 'docs', 200)) {
      check(rows.length < 200, '每库最多同步 200 份文档')
      const remote = segment(text(doc.id, 128))
      allow(
        (!doc.dataset_id || doc.dataset_id === dataset) &&
          doc.status !== '0' &&
          !rows.some((r) => r.remote === remote),
        '索引包含未授权、停用或重复的文档',
      )
      const chunks = await page(path + '/' + remote + '/chunks', 'chunks', 500)
      check(chunks.length > 0, '文档尚未建立索引，请完成解析后再切换')
      const body = text(
        chunks
          .map((c) => {
            allow(
              (!c.dataset_id || c.dataset_id === dataset) &&
                (!c.document_id || c.document_id === remote) &&
                c.available !== false &&
                c.available_int !== 0,
              '有片段已停用或超出文档范围',
            )
            return text(c.content, 100000)
          })
          .join('\n'),
        100000,
      )
      rows.push({ dataset, remote, name: text(doc.name || doc.document_name, 120), body })
    }
  }
  check(rows.length, '远程索引为空')
  return rows
}

function verify(team: Space, x: Action, user: string) {
  const s = required(team.services.find((s) => s.id === x.id))
  allow(
    !s.policy?.link && !s.policy?.formal && !s.policy?.policies?.length,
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

async function prepare(store: Store, team: Space, s: Service, x: Action) {
  const active = x.backend === 'ragflow'
  check(active || x.backend === 'local')
  if (!active && s.type === 'knowledge') return
  const source = s.type === 'ragflow' ? s.source : text(x.source)
  const ep = required(store.registry.get(team.id, source), '请选择有效的 RAGFlow 连接')
  const rows = await snapshot(ep, AbortSignal.timeout(60000))
  return { ep, rows }
}

export async function switchIndex(store: Store, user: string, x: Action, confirm: () => void) {
  const original = store.space(user, x.team).team
  const current = verify(original, x, user).s
  check(x.confirmed === true, '请确认切换范围')
  const data = await prepare(store, original, current, x)
  return store.atomic(() => {
    confirm()
    const team = store.space(user, x.team).team
    const { s, me } = verify(team, x, user)
    check(
      JSON.stringify(current.index) === JSON.stringify(s.index),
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
      }
      const docs = required(s.documents)
      check(docs.length === rows.length, '两侧文档数量不一致，保留原检索方式')
      for (const doc of docs) {
        const local = required(
          store.db
            .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
            .get(team.id, s.id, doc.id, doc.v),
        )
        const matches = rows.filter(
          (r) =>
            normalized(r.body) === normalized(String(local.body)) &&
            !mapping.some((m) => m.remote === r.remote),
        )
        const row = matches.length === 1 ? matches[0] : matches.find((r) => r.name === doc.name)
        check(row, '未能核对文档“' + doc.name + '”，请检查索引内容和版本')
        mapping.push({ id: doc.id, v: doc.v, remote: row.remote, dataset: row.dataset })
      }
      s.index = { source: ep.id, at: ep.at, active, documents: mapping }
    } else if (s.index) s.index.active = false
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
