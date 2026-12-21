import { allow, check, digest, number, required, text, uid, AppError } from '../../domain/core.ts'
import { emitEvent } from '../logs/public.ts'
import { documentExportDenied } from '../governance/public.ts'
import { assetFor, expireFiles, saveAsset, types, type Asset } from './file-assets.ts'
import { fileHash, maxFileBytes } from '../../infrastructure/objects/objects.ts'
import type { Jobs } from '../jobs/public.ts'
import type { Action } from '@mira/domain/types'
import { jobLabel, type WorkItem } from '@mira/domain/web'
import { csvText, tableData } from '@mira/domain/downloads'
import { workbook } from '@mira/domain/workbook'

type FileData = { name: string; bytes: Buffer }
type ExportData = ReturnType<Jobs['exportContent']>

function documentTime(at: number) {
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at)
}
function markdown(
  j: Pick<WorkItem, 'created' | 'text' | 'name' | 'v' | 'answer' | 'error' | 'status' | 'sources'> & {
    files: { name: string }[]
  },
) {
  return (
    '## ' +
    documentTime(j.created) +
    '\n\n' +
    j.text +
    '\n\n' +
    (j.files.length ? '附件：' + j.files.map((f) => f.name).join('、') + '\n\n' : '') +
    '### ' +
    j.name +
    ' v' +
    j.v +
    '\n\n' +
    (j.answer || j.error || jobLabel[j.status]) +
    '\n\n' +
    (j.sources.length ? '来源：' + j.sources.join('、') : '')
  )
}

function render(data: ExportData, format: string): FileData {
  if ('items' in data && data.items) {
    check(format === 'md')
    return {
      name: data.title + '.md',
      bytes: Buffer.from('# ' + data.title + '\n\n' + data.items.map(markdown).join('\n\n---\n\n')),
    }
  }
  check('answer' in data && data.id && typeof data.answer === 'string')
  const name = data.name + '-' + data.id.slice(-6) + '.' + format
  if (format === 'md' || format === 'txt') return { name, bytes: Buffer.from(data.answer) }
  const rows = tableData(data.answer)
  check(rows.length > 0, '未找到可导出的表格')
  if (format === 'csv') return { name, bytes: Buffer.from(csvText(rows)) }
  check(format === 'xlsx', '导出格式不支持')
  try {
    return { name, bytes: Buffer.from(workbook(rows)) }
  } catch {
    throw new AppError('表格超出导出范围，请下载 Markdown 原文')
  }
}

// The short-lived copy only caches explicitly requested download bytes. A
// cache hit never bypasses current source, membership, or export policy checks.
export async function exported(jobs: Jobs, user: string, x: Action, signal: AbortSignal, valid: () => void) {
  check((x.kind === 'session' || x.kind === 'answer') && !x.copy)
  const store = jobs.store,
    control = store.control
  const team = text(x.team),
    target = text(x.kind === 'session' ? x.session : x.id),
    format = text(x.format, 8)
  const scope = x.kind + '/' + format
  const data = jobs.exportContent(user, x)
  const version = digest(JSON.stringify(data))
  const verify = () => {
    signal.throwIfAborted()
    valid()
    allow(
      digest(JSON.stringify(jobs.exportContent(user, x, false))) === version,
      '导出内容已变更，请刷新后重试',
    )
  }
  if (!control?.info().objects) return { ...render(data, format), verify }
  const existing = assetFor(store.db, team, user, 'export', target, scope, 0)
  if (existing?.textHash === version) {
    const bytes = await control.download(existing, signal)
    verify()
    return { name: existing.name, bytes, verify }
  }
  const { name, bytes } = render(data, format)
  check(bytes.length > 0 && bytes.length <= maxFileBytes, '导出超过 10 MiB，请改为分条下载', 413)
  const id = uid()
  try {
    const hash = await control.upload(
      team,
      id,
      (async function* () {
        yield bytes
      })(),
      bytes.length,
      signal,
    )
    check(hash === fileHash(bytes))
    verify()
    const created = Date.now()
    store.atomic(() => {
      expireFiles(store.db)
      store.db
        .prepare("DELETE FROM fileAssets WHERE kind='export' AND team=? AND actor=? AND target=? AND scope=?")
        .run(team, user, target, scope)
      saveAsset(store.db, {
        id,
        team,
        actor: user,
        kind: 'export',
        target,
        scope,
        slot: 0,
        name,
        media: types[format],
        size: bytes.length,
        hash,
        textHash: version,
        login: '',
        created,
        expires: created + 3600000,
      })
    })
    await control.flush()
    verify()
    return { name, bytes, verify }
  } catch (error) {
    await control.discard(team, id)
    if (error instanceof AppError) throw error
    throw new AppError('导出文件暂时无法保存', 503)
  }
}

export async function original(jobs: Jobs, user: string, x: Action, signal: AbortSignal, valid: () => void) {
  const store = jobs.store,
    control = store.control
  check(control?.info().objects, '此部署没有保存原件', 404)
  const teamId = text(x.team)
  store.space(user, teamId)
  const authorize = (): Asset => {
    valid()
    const { team, me } = store.space(user, teamId)
    let f: Asset | undefined
    if (x.kind === 'attachment') {
      const input = jobs.originalAttachment(user, x)
      f = assetFor(store.db, team.id, user, 'attachment', text(x.id), '', number(x.index, 3, 0))
      allow(f && input.name === f.name && digest(input.text) === f.textHash, '该原件已不可访问')
    } else {
      check(x.kind === 'document')
      const version = number(x.v, 1000000)
      const doc = store.knowledge.read(team, me, x)
      const denied = documentExportDenied(store, team, user)
      allow(!denied, denied)
      f = assetFor(store.db, team.id, user, 'document', text(x.doc), text(x.id), version)
      allow(f && digest(doc.content.trim()) === f.textHash, '该版本没有可供你下载的原件')
    }
    return required(f)
  }
  let allowed = false
  try {
    const f = authorize()
    const bytes = await control.download(f, signal)
    signal.throwIfAborted()
    const verify = () => allow(authorize().id === f.id)
    verify()
    allowed = true
    return { name: f.name, bytes, verify }
  } finally {
    emitEvent(store, teamId, {
      kind: 'audit',
      source: 'export',
      code: 'EXPORT',
      action: '下载原件',
      actor: user,
      status: allowed ? 'allowed' : 'denied',
      delivery: allowed ? 'unknown' : 'blocked',
      count: allowed ? 1 : 0,
      fields: [x.kind === 'attachment' ? 'attachment' : 'document'],
      job: x.kind === 'attachment' && typeof x.id === 'string' ? x.id : undefined,
    })
  }
}
