import type { DatabaseSync } from 'node:sqlite'
import type { Action, Space } from '@mira/domain/types'
import type { Service } from '@mira/contracts/mcp'
import type { DocumentMeta, KnowledgeFolder } from '@mira/contracts/knowledge'
import { check, ids, list, required, text, uid } from '../../domain/core.ts'
import { policyText } from './policy-doc-source.ts'

export function folderOf(s: Service, folder: unknown) {
  return folder
    ? required(
        s.folders?.find((f) => f.id === text(folder)),
        '目录已变更，请刷新后重试',
      ).id
    : undefined
}

export function editFolder(s: Service, x: Action) {
  check(s.at === x.at, '目录或文件已更新，请刷新重试', 409)
  const folders = (s.folders ??= [])
  const current = x.folder
    ? required(
        folders.find((f) => f.id === x.folder),
        '目录不存在',
      )
    : undefined
  if (x.remove === true) {
    const folder = required(current)
    check(
      !folders.some((f) => f.parent === folder.id) && !s.documents?.some((d) => d.folder === folder.id),
      '目录中仍有文件或子目录，请先移走内容（包括回收站）',
    )
    s.folders = folders.filter((f) => f.id !== folder.id)
    s.at = Math.max(Date.now(), s.at + 1)
    return { action: '删除空目录', target: s.name, detail: folder.name, result: s.id }
  }
  const name = policyText(x.name, 60)
  check(!/[\\/\u0000-\u001f]/.test(name) && !['.', '..'].includes(name), '目录名不能包含路径分隔符或控制字符')
  const parent = folderOf(s, x.parent)
  check(current || folders.length < 200, '最多支持 200 个目录')
  check(!folders.some((f) => f !== current && f.parent === parent && f.name === name), '同级目录不能重名')
  const folder: KnowledgeFolder = { id: current?.id || uid(), name, parent }
  const next = [...folders.filter((f) => f !== current), folder]
  const byId = new Map(next.map((f) => [f.id, f]))
  for (const item of next) {
    let p: KnowledgeFolder | undefined = item
    const trail = new Set<string>()
    while (p) {
      check(!trail.has(p.id), '目录不可移入自身或下级目录')
      trail.add(p.id)
      check(trail.size <= 12, '目录最多支持 12 层')
      p = p.parent ? required(byId.get(p.parent)) : undefined
    }
  }
  s.folders = next
  s.at = Math.max(Date.now(), s.at + 1)
  return { action: current ? '更新目录' : '新建目录', target: s.name, detail: name, result: folder.id }
}

type Indexer = (doc: DocumentMeta, body: string) => void
export function batchDocuments(db: DatabaseSync, team: Space, s: Service, x: Action, reindex: Indexer) {
  check(s.at === x.at, '资料已更新，请刷新并核对所选文件', 409)
  const rows = list(
    x.docs,
    (r) => {
      const d = required(
        s.documents?.find((d) => d.id === text(r.id)),
        '文件不存在',
      )
      check(d.v === r.v, '文件已换版，请重新选择', 409)
      return d
    },
    200,
  )
  check(rows.length, '请先选择文档')
  check(new Set(rows.map((d) => d.id)).size === rows.length, '请勿重复选择同一文档')
  const labels = {
    move: '移动文档',
    tags: '设置标签',
    enable: '启用检索',
    disable: '停用检索',
    archive: '移入回收站',
    restore: '恢复文档',
    rebuild: '重建索引',
  } as const
  check(Object.hasOwn(labels, x.action), '不支持的文档操作')
  const action = x.action as keyof typeof labels
  if (action === 'archive' || action === 'disable') check(x.confirmed === true, '请确认使用范围与影响')
  const folder = action === 'move' ? folderOf(s, x.folder) : undefined
  const tags = action === 'tags' ? ids(x.tags, 12).map((tag) => policyText(tag, 24)) : undefined
  if (action === 'rebuild') check(!s.index?.active, '请在 RAGFlow 中核对后重建索引')
  for (const doc of rows) {
    check(action === 'restore' ? !!doc.archivedAt : !doc.archivedAt, '请先核对文件所在目录')
    if (action === 'move') doc.folder = folder
    if (action === 'tags') doc.tags = tags
    if (action === 'enable') {
      check(
        !s.index?.active || s.index.documents.some((d) => d.id === doc.id && d.v === doc.v),
        '该版本尚未建索引，请先切回本地，启用后重新核对',
      )
      delete doc.disabled
    }
    if (action === 'disable') doc.disabled = true
    if (action === 'archive') doc.archivedAt = Date.now()
    if (action === 'restore') {
      delete doc.archivedAt
      // Explicit re-enabling avoids accidentally bringing stale material online.
      doc.disabled = true
    }
    if (action === 'rebuild') {
      const row = required(
        db
          .prepare('SELECT body FROM documents WHERE team=? AND service=? AND doc=? AND v=?')
          .get(team.id, s.id, doc.id, doc.v),
      )
      reindex(doc, String(row.body))
    }
  }
  s.at = Math.max(s.at + 1, Date.now())
  return {
    action: labels[action],
    target: s.name,
    detail:
      rows.length +
      ' 份 · ' +
      rows
        .slice(0, 4)
        .map((d) => d.name)
        .join('、'),
    result: s.id,
  }
}

// Only ancestors of visible documents may be listed for a limited reader.
export function folderProjection(s: Service, docs?: DocumentMeta[], full = false) {
  if (full) return s.folders
  if (!docs?.length || !s.folders) return undefined
  const byId = new Map(s.folders.map((f) => [f.id, f]))
  const visible = new Set<string>()
  for (const d of docs) {
    let id = d.folder
    while (id && !visible.has(id)) {
      visible.add(id)
      id = byId.get(id)?.parent
    }
  }
  return s.folders.filter((f) => visible.has(f.id))
}
