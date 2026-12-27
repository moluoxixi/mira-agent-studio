import { knowledgeQueries } from './repository.generated.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Action } from '@mira/domain/types'
import type { IndexCopy } from '@mira/contracts/knowledge'
import { allow, check, required, uid } from '@mira/runner/guards'
import { searchableDocument } from '@mira/domain/knowledge'
import { requireLibraryAdmin } from './platform-library.ts'
import { libraryScope } from '../library-access/public.ts'
import { normalized } from './knowledge.ts'
import { ragflowData } from './ragflow-data.ts'

const filename = (copy: IndexCopy) => 'mira_' + copy.id + '_v' + copy.v + '.txt'
const complete = (copy: IndexCopy) => copy.state === 'ready' || copy.state === 'failed'
const auditLabel: Record<IndexCopy['state'], string> = {
  sending: '准备发送',
  queued: '已上传',
  parsing: '已提交解析',
  ready: '已核对',
  failed: '核对失败',
  uncertain: '需要核对回执',
  removing: '准备清理',
}

// The local document is authoritative. There is no cross-system transaction:
// record intent first, never repeat an ambiguous upload, reconcile by the
// server-generated name and id. The active index changes only in switchIndex.
export async function indexCopy(
  store: Workspace,
  user: string,
  x: Action,
  signal: AbortSignal,
  confirm: () => void,
) {
  function access() {
    confirm()
    const { team, me } = store.space(user, x.team)
    const s = requireLibraryAdmin(store, team, user, x.id)
    allow(
      s.type === 'knowledge' &&
        !s.policy?.formal &&
        !s.policy?.policies?.length &&
        !libraryScope(team, s, [user], 'read'),
      '仅完整授权的自建资料可准备索引',
    )
    const ep = required(store.registry.get(team.id, x.source), '专用索引连接已失效')
    allow(
      ep.kind === 'ragflow' && !ep.target && ep.allowIndexing && ep.keySet && ep.datasets?.length === 1,
      '请先登记允许写入的专用 RAGFlow 数据集',
    )
    check(
      x.at === s.at && x.revision === (s.policy?.revision || 0) && x.sourceAt === ep.at,
      '来源、正文或授权已改变，请刷新',
      409,
    )
    return { s, team, ep, me }
  }
  const { s, ep, team } = access()
  const stage = x.op === 'stage',
    remove = x.op === 'unstage'
  check(stage || remove || x.op === 'inspectIndex')
  if (stage || remove) check(x.confirmed === true, '请明确确认将要处理的正文版本和数据集')
  const doc = s.documents?.find((d) => d.id === x.doc && d.v === x.v)
  const current = s.copies?.find((c) => c.doc === x.doc && c.v === x.v && c.source === ep.id)
  if (!remove) check(doc && searchableDocument(doc), '该版本已换版、停用或归档')
  if (current) check(current.id === x.copy && current.at === x.copyAt, '索引记录已更新，请刷新', 409)
  else check(stage && !x.copy && (s.copies?.length || 0) < 800, '找不到该索引记录，或需清理旧副本')
  if (remove) {
    check(current && current.sourceAt === ep.at, '来源已变化，无法确认远端副本的归属')
    check(
      !s.index?.active ||
        s.index.source !== ep.id ||
        !s.index.documents.some((d) => d.remote === current.remote),
      '不能移除正在使用的索引',
    )
    check(
      complete(current) || current.state === 'uncertain' || current.at + 60000 < Date.now(),
      '请等待解析完成，或一分钟后再核对',
    )
  }
  if (stage && current)
    check(
      current.state === 'failed' && current.remote && current.sourceAt === ep.at,
      '请先核对已有副本，不能重复上传',
    )
  const body = remove
    ? ''
    : String(
        required(
          knowledgeQueries(store.db).getDocumentsBodyByTeamServiceDoc({
            team: team.id,
            service: s.id,
            doc: x.doc,
            v: x.v,
          }),
        ).body,
      )
  let record: IndexCopy = current
    ? { ...current }
    : { id: uid(), doc: x.doc, v: x.v, source: ep.id, sourceAt: ep.at, state: 'sending', by: user, at: 0 }
  const find = () => {
    const ctx = access()
    const old = ctx.s.copies?.find((c) => c.doc === x.doc && c.v === x.v && c.source === ep.id)
    check(
      !record.at ? !old : old?.id === record.id && old.at === record.at,
      '索引已经更新，请刷新后重试',
      409,
    )
    return ctx
  }
  function save(fields: Partial<IndexCopy> | null) {
    return store.atomic(() => {
      const { s, me, team } = find()
      s.copies = (s.copies || []).filter((c) => c.id !== record.id)
      const before = record.state
      if (fields) {
        record = { ...record, ...fields, at: Math.max(Date.now(), record.at + 1) }
        s.copies.push(record)
      }
      store.write(team)
      if (!fields || before !== record.state || stage || remove)
        store.audit(team.id, {
          at: Date.now(),
          by: me.name,
          action: '维护 RAGFlow 索引',
          target: s.name,
          detail:
            ep.name +
            ' · ' +
            record.doc +
            ' v' +
            record.v +
            ' · ' +
            (fields ? auditLabel[record.state] : '已清理'),
        })
      return fields ? record : null
    })
  }
  const client = await ragflowData(ep, signal, find)
  const docs = await client.documents()
  find()
  if (stage && !current) {
    check(!s.index?.active, '请先切回本地再准备新版本')
    // Never add a document to a third-party dataset or one shared with another application.
    check(
      docs.every((d) =>
        s.copies?.some((c) => c.source === ep.id && c.remote === d.id && filename(c) === d.name),
      ),
      '此数据集已有其他来源或未核对的资料。请使用专用空数据集，或先核对回执',
    )
    save({ state: 'sending' })
    if (store.control) await store.control.flush()
    let remote: string
    try {
      remote = await client.upload(filename(record), body)
    } catch {
      return save({ state: 'uncertain', reason: '上传回执未确认。请核对副本，暂不重复发送。' })
    }
    save({ state: 'queued', remote })
  }
  if (stage) {
    if (current) {
      const row = docs.find((d) => d.id === current.remote && d.name === filename(current))
      check(row && (row.state === 'failed' || row.state === 'queued'), '请核对远端解析状态')
      save({ state: 'queued', reason: undefined })
    }
    if (store.control) await store.control.flush()
    try {
      await client.parse(required(record.remote))
    } catch {
      return save({ state: 'uncertain', reason: '解析回执未确认，请刷新状态，暂不重复提交。' })
    }
    return save({ state: 'parsing', reason: undefined })
  }
  const matches = docs.filter((d) => d.name === filename(record))
  check(matches.length <= 1, '存在多个同名副本，请先在来源核对')
  const row = matches[0]
  if (record.remote) check(!row || row.id === record.remote, '同名副本标识已变化，停止处理')
  if (remove) {
    if (!row) {
      check(!docs.some((d) => d.id === record.remote), '远端名称已改变，不能移除')
      check(complete(record) || record.at + 60000 < Date.now(), '回执尚未确认，请一分钟后再核对')
      return save(null)
    }
    allow(record.remote && row.id === record.remote, '请先核对回执和副本归属')
    save({ state: 'removing' })
    if (store.control) await store.control.flush()
    try {
      await client.remove(row.id)
      check(!(await client.documents()).some((d) => d.id === row.id))
    } catch {
      return save({ state: 'uncertain', reason: '未能核对清理结果。请刷新状态。' })
    }
    return save(null)
  }
  if (!row) {
    if (record.state === 'sending' && record.at + 60000 > Date.now()) return record
    return save({ state: 'uncertain', reason: '未找到同名副本，请检查服务上的文档清单。' })
  }
  if (!record.remote && record.state === 'sending' && record.at + 60000 > Date.now()) return record
  const fields = { remote: row.id, progress: row.progress, chunks: row.chunks }
  if (row.state === 'failed')
    return save({ ...fields, state: 'failed', reason: '上游解析失败，请检查解析器后重新解析。' })
  if (row.state === 'ready') {
    const parts = await client.chunks(row.id, true)
    if (!parts.length || (row.chunks && row.chunks !== parts.length))
      return save({ ...fields, state: 'parsing', reason: '片段尚未全部可读，正在等待索引更新。' })
    const parsed = parts.map((c) => c.content).join('\n')
    if (normalized(parsed) !== normalized(body))
      return save({
        ...fields,
        state: 'failed',
        reason: '解析片段与本地版本不一致，不能启用。请检查并清理后重建。',
      })
    return save({
      ...fields,
      state: 'ready',
      sourceAt: ep.at,
      reason: undefined,
      progress: 1,
      chunks: parts.length,
    })
  }
  if (row.state === 'queued' && (record.state === 'uncertain' || record.at + 60000 < Date.now()))
    return save({ ...fields, state: 'failed', reason: '上游尚未开始解析，核对后可以重新提交。' })
  if (record.progress === row.progress && record.chunks === row.chunks && record.state === 'parsing')
    return record
  return save({ ...fields, state: 'parsing', reason: undefined })
}
