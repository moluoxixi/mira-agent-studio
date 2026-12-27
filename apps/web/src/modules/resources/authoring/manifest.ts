import { PlatformError } from '../../../utils/request/platform.ts'
import { isJobFile, type JobFile } from '@mira/contracts/jobs/platform'

export type SourceFile = { fileId: string; position: number; digest: string }
export type Intake = {
  intakeId: string
  revision: number
  state: 'preparing' | 'ready' | 'confirmed'
  agentId: string
  version: number
  basisId: string
  jobId?: string
  count: number
  contextRemaining: number
  modelRemainingBytes: number
  missing: number[]
  manifestDigest: string
  expiresAt: number
  items: (SourceFile & JobFile)[]
}

export const positions = Array.from({ length: 13 }, (_, i) => i + 1)
const id = (v: unknown) => typeof v === 'string' && /^[\w-]{1,96}$/.test(v)
const digest = (s: string) => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s)
const positive = (n: number) => Number.isSafeInteger(n) && n > 0
export function readManifest(input: unknown) {
  const v = input as Intake
  if (
    !v ||
    !id(v.intakeId) ||
    !id(v.agentId) ||
    !id(v.basisId) ||
    (v.jobId !== undefined && !id(v.jobId)) ||
    !positive(v.version) ||
    !positive(v.revision) ||
    !positive(v.expiresAt) ||
    !Array.isArray(v.items) ||
    !Array.isArray(v.missing) ||
    v.missing.some((n) => !positions.includes(n)) ||
    !Number.isSafeInteger(v.contextRemaining) ||
    v.contextRemaining < v.missing.length * 8 ||
    v.contextRemaining > 120000 ||
    !Number.isSafeInteger(v.modelRemainingBytes) ||
    v.modelRemainingBytes < v.missing.length * 8 ||
    v.modelRemainingBytes > 1048576 ||
    v.items.length !== v.count ||
    !digest(v.manifestDigest) ||
    v.items.some((x) => !isJobFile(x) || !positions.includes(x.position)) ||
    new Set(v.items.map((x) => x.position)).size !== v.count ||
    new Set(v.items.map((x) => x.digest)).size !== v.count ||
    new Set(v.items.map((x) => x.fileId)).size !== v.count ||
    positions.filter((n) => !v.items.some((x) => x.position === n)).join(',') !== v.missing.join(',') ||
    (v.count < 13 ? v.state !== 'preparing' || !!v.jobId : v.state !== (v.jobId ? 'confirmed' : 'ready'))
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return v
}

export function splitSelection(files: File[], deferred = 12) {
  if (files.length < 13) return { batch: files, later: [] as File[] }
  if (files.length !== 13 || !Number.isInteger(deferred) || !files[deferred])
    throw Error('最多选择 13 份原件，请核对留到第 2 批的文件')
  return { batch: files.filter((_, i) => i !== deferred), later: [files[deferred]] }
}

export async function prepareBatch(current: Intake, files: File[]) {
  if (!files.length || files.length > 12) throw Error('每批请选择 1 至 12 份原件')
  if (current.state !== 'preparing' || files.length > current.missing.length)
    throw Error('原件数量超过剩余位置，请减少本批份数')
  const seen = new Map(current.items.map((x) => [x.digest, x.position]))
  const items = []
  const encoder = new TextEncoder()
  let remaining = current.contextRemaining
  let remainingBytes = current.modelRemainingBytes
  for (const file of files) {
    if (file.size < 1 || file.size > 10 * 1024 * 1024)
      throw Error(file.name + ' 为空或超过 10 MiB，请换用有效原件')
    if (!/\.(txt|md|csv|tsv|json|log|pdf|docx|xlsx)$/i.test(file.name))
      throw Error(file.name + ' 格式不受支持，请改用文本、表格、Word 或 PDF 原件')
    let bytes: ArrayBuffer, hash: ArrayBuffer
    try {
      bytes = await file.arrayBuffer()
      hash = await crypto.subtle.digest('SHA-256', bytes)
    } catch {
      throw Error(file.name + ' 无法读取或核对，请重新选择原件')
    }
    // For office documents the server measures the extracted text before accepting the batch.
    let length = 1,
      utf8Length = 1
    if (!/\.(pdf|xlsx|docx)$/i.test(file.name)) {
      let text: string
      try {
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      } catch {
        throw Error(file.name + ' 不是有效的 UTF-8 文本，请转换编码后重新选择')
      }
      if (!text.trim() || text.includes('\0')) throw Error(file.name + ' 缺少可读取的文本，请更换原件')
      if (text.length > 100000) throw Error(file.name + ' 超过单份 10 万字符上限，请精简后重新选择')
      length = text.length
      utf8Length = bytes.byteLength
    }
    remaining -= file.name.length + 3 + length
    remainingBytes -= encoder.encode(file.name).byteLength + 3 + utf8Length
    const reserve = (current.missing.length - items.length - 1) * 8
    if (remaining < reserve)
      throw Error('原件文本合计超过剩余容量，请精简本批内容或缩短文件名。已入册的原件不变。')
    if (remainingBytes < reserve)
      throw Error('本批原件超过当前模型可接收的 UTF-8 字节数，请精简内容或缩短文件名。已入册的原件不变。')
    const digest = Array.from(new Uint8Array(hash), (x) => x.toString(16).padStart(2, '0')).join('')
    if (seen.has(digest))
      throw Error(file.name + ' 与原件 ' + seen.get(digest) + ' 重复，已保留原件，请另选文件')
    const position: number = current.missing[items.length]
    seen.set(digest, position)
    items.push({ position, digest, file })
  }
  return items
}

export type ReportAction = 'approve' | 'generate' | 'rebuild'
export type IntakeReport = {
  intakeId: string
  jobId: string
  state: string
  revision: number
  phase: 'both' | 'first' | 'last' | 'review' | 'approved' | 'report' | 'incomplete' | 'done'
  evidenceDigest: string
  missing: number[]
  items: (SourceFile & { batch: number; batchRevision: number; excerpt?: string; result?: string })[]
}
type ReportJob = {
  jobId: string
  revision: number
  state: string
  files?: JobFile[]
  answer?: { text: string }
}

export function readIntakeReport(input: unknown, job: ReportJob) {
  const report = input as IntakeReport
  const invalid = () => {
    throw Error('原件、依据或任务进度已变化，请刷新原任务后重新核对')
  }
  if (
    !report ||
    typeof report.intakeId !== 'string' ||
    !report.intakeId ||
    report.jobId !== job.jobId ||
    report.revision !== job.revision ||
    report.state !== job.state ||
    !digest(report.evidenceDigest) ||
    !Array.isArray(report.items) ||
    report.items.length !== 13 ||
    !Array.isArray(report.missing) ||
    job.files?.length !== 13 ||
    !['both', 'first', 'last', 'review', 'approved', 'report', 'incomplete', 'done'].includes(report.phase) ||
    (job.state === 'succeeded') !== (report.phase === 'done') ||
    (job.state === 'waiting' && !['review', 'approved', 'incomplete'].includes(report.phase)) ||
    (['approved', 'report', 'done'].includes(report.phase) && report.missing.length) ||
    (report.phase === 'incomplete' && !report.missing.length) ||
    report.missing.some((n, i) => !positions.includes(n) || (i > 0 && report.missing[i - 1] >= n))
  )
    invalid()
  const delivered = job.answer?.text
    .trim()
    .split(/\r?\n/)
    .map((line) => line.trim())
  for (const [i, item] of report.items.entries()) {
    const file = job.files?.[i]
    if (
      !item ||
      !file ||
      item.position !== i + 1 ||
      item.fileId !== file.fileId ||
      item.digest !== file.digest ||
      item.batch !== (i === 12 ? 2 : 1) ||
      !positive(item.batchRevision) ||
      (item.excerpt !== undefined &&
        (typeof item.excerpt !== 'string' ||
          !item.excerpt.trim() ||
          /[\r\n]/.test(item.excerpt) ||
          new TextEncoder().encode(item.excerpt).length > 256))
    )
      invalid()
    if (report.phase === 'incomplete' ? !item.excerpt : report.missing.includes(i + 1) === !!item.excerpt)
      invalid()
    if (report.phase === 'done') {
      const prefix = '[' + String(i + 1).padStart(2, '0') + '] ' + item.excerpt + ' | '
      if (
        typeof item.result !== 'string' ||
        !item.result.startsWith(prefix) ||
        !item.result.slice(prefix.length).trim() ||
        !delivered?.includes(item.result)
      )
        invalid()
    } else if (item.result !== undefined) invalid()
  }
  return report
}

export type Site = {
  siteId: string
  revision?: number
  version: number
  liveVersion?: number
  state: 'draft' | 'pending' | 'published' | 'withdrawn'
  title: string
  sku: string
  jobId?: string
}
export type Frame = Site & { html: string }
export type Edit = {
  siteId: string
  editId: string
  expiresAt: number
  title: string
  html: string
  sample: true
}
export const siteStates = { draft: '草稿', pending: '待审核', published: '已发布', withdrawn: '已撤回' }
export function inventorySku(sku: string) {
  return /^[A-Z0-9][A-Z0-9_-]{1,31}$/.test(sku)
}
export function readSite(value: unknown) {
  const s = value as Site
  if (
    !s ||
    typeof s.siteId !== 'string' ||
    !s.siteId ||
    (s.jobId !== undefined && (typeof s.jobId !== 'string' || !s.jobId)) ||
    !positive(s.version) ||
    typeof s.title !== 'string' ||
    !s.title ||
    typeof s.sku !== 'string' ||
    !s.sku ||
    !Object.hasOwn(siteStates, s.state) ||
    (s.revision !== undefined && !positive(s.revision)) ||
    (s.liveVersion !== undefined && !positive(s.liveVersion))
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return s
}

// Match the server-owned prefix before any authored markup. The frame is also opaque to the app.
const header =
  '<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">\n' +
  "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; frame-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'\">\n"
export function frameBody(html: string) {
  if (typeof html !== 'string' || !html.startsWith(header)) throw new PlatformError(502, 'BAD_RESPONSE')
  return html.slice(header.length)
}
export function readFrame(value: unknown, siteId: string, version: number) {
  const v = readSite(value) as Frame
  if (v.siteId !== siteId || v.version !== version || Object.hasOwn(v, 'quantity'))
    throw new PlatformError(502, 'BAD_RESPONSE')
  frameBody(v.html)
  return v
}
