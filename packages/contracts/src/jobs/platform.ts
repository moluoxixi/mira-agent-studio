import { isAgentPath, isJob, paymentReady, type AgentPath, type JobSummary } from '../platform.ts'

/** The first turn echoes the exact published offer. Later turns only reference their original session. */
export type FirstTurn = Pick<AgentPath, 'agentId' | 'basisId'> & { selection: AgentPath }

export function confirmedRoute(input: FirstTurn, value: unknown) {
  const path = input.selection
  if (!isAgentPath(path) || !isAgentPath(value) || path.state !== 'active' || path.purpose !== 'chat')
    return false
  if (!paymentReady(path) || !paymentReady(value)) return false
  const fields = [
    'agentId',
    'basisId',
    'state',
    'purpose',
    'title',
    'version',
    'revision',
    'payer',
    'sponsorSpace',
    'sponsorship',
    'targetKind',
    'target',
    'expiresMs',
  ] as const
  return (
    input.agentId === path.agentId &&
    input.basisId === path.basisId &&
    fields.every((key) => path[key] === value[key]) &&
    path.choice?.kind === value.choice?.kind &&
    path.choice?.revision === value.choice?.revision &&
    (path.choice?.kind !== 'pilot' ||
      (value.choice?.kind === 'pilot' && path.choice.expiresMs === value.choice.expiresMs)) &&
    JSON.stringify(path.fields) === JSON.stringify(value.fields) &&
    JSON.stringify(path.tools) === JSON.stringify(value.tools)
  )
}

export type AnswerSnapshot = {
  attemptId: string
  offset: 0
  text: string
  length: number
  updatedMs: number
  finished: boolean
}
export type JobFile = { fileId: string; name: string; mediaType: string; size: number; digest: string }
export type JobCitation = { citationId: string; title: string }
export type JobDetail = JobSummary & {
  text: string
  answer?: AnswerSnapshot
  callId?: string
  operationId?: string
  retryable?: boolean
  reviewPending?: boolean
  channel?: 'chat' | 'staff' | 'a2a' | 'intake' | 'delegate'
  purchaseStep?: 'purchase' | 'reserve' | 'ship'
  files?: JobFile[]
  citations?: JobCitation[]
}
export type Progress = { seq: number; attemptId: string; type: string; occurredMs: number }
export type ProgressPage = {
  lastSeq: number
  terminal: boolean
  items: Progress[]
  answer?: AnswerSnapshot
  reset?: boolean
  snapshot?: JobSummary
}

const positive = (value: number) => Number.isSafeInteger(value) && value > 0
const id = (value: string) => typeof value === 'string' && /^[\w-]{1,96}$/.test(value)
export function isSnapshot(value: AnswerSnapshot, attempt?: string) {
  return (
    !!value &&
    id(value.attemptId) &&
    (!attempt || value.attemptId === attempt) &&
    value.offset === 0 &&
    typeof value.text === 'string' &&
    value.text.length === value.length &&
    positive(value.updatedMs) &&
    typeof value.finished === 'boolean' &&
    !/[\uD800-\uDFFF]/u.test(value.text)
  )
}
export function isJobFile(file: JobFile) {
  return (
    !!file &&
    id(file.fileId) &&
    positive(file.size) &&
    file.size <= 10 * 1024 * 1024 &&
    typeof file.name === 'string' &&
    /^[^/\\:\x00-\x1f\x7f]{1,200}$/u.test(file.name) &&
    !file.name.startsWith('.') &&
    file.name.trim() === file.name &&
    typeof file.digest === 'string' &&
    /^[a-f0-9]{64}$/.test(file.digest) &&
    typeof file.mediaType === 'string' &&
    /^[a-zA-Z0-9+.-]+\/[a-zA-Z0-9+.-]{1,128}$/.test(file.mediaType)
  )
}

export function isJobDetail(value: unknown): value is JobDetail {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const job = value as JobDetail
  if (!isJob(job) || typeof job.text !== 'string') return false
  const { files, citations, purchaseStep, answer } = job
  return (
    [job.callId, job.operationId].every((value) => value === undefined || id(value)) &&
    [job.reviewPending, job.retryable].every((value) => value === undefined || typeof value === 'boolean') &&
    (job.channel === undefined || ['chat', 'staff', 'a2a', 'intake', 'delegate'].includes(job.channel)) &&
    (purchaseStep === undefined ||
      (job.tool === 'purchase_fulfillment' && ['purchase', 'reserve', 'ship'].includes(purchaseStep))) &&
    (files === undefined ||
      (Array.isArray(files) &&
        files.length <= 13 &&
        files.every(isJobFile) &&
        new Set(files.map((file) => file.fileId)).size === files.length)) &&
    (citations === undefined ||
      (Array.isArray(citations) &&
        citations.length <= 12 &&
        citations.every(
          (source) =>
            source && id(source.citationId) && typeof source.title === 'string' && !!source.title.trim(),
        ) &&
        new Set(citations.map((source) => source.citationId)).size === citations.length)) &&
    (answer === undefined || isSnapshot(answer, job.attemptId)) &&
    (job.state !== 'succeeded' || !!answer?.finished)
  )
}
export function isProgress(entry: Progress) {
  return !!entry && positive(entry.seq) && id(entry.attemptId) && id(entry.type) && positive(entry.occurredMs)
}
export function isProgressPage(page: ProgressPage, job: string, cursor: number) {
  if (
    !page ||
    !positive(page.lastSeq) ||
    typeof page.terminal !== 'boolean' ||
    !Array.isArray(page.items) ||
    (page.answer !== undefined && !isSnapshot(page.answer))
  )
    return false
  if (page.reset)
    return !!page.snapshot && isJob(page.snapshot) && page.snapshot.jobId === job && !page.items.length
  return (
    cursor + page.items.length <= page.lastSeq &&
    (!!page.items.length || cursor === page.lastSeq) &&
    page.items.every((entry, i) => isProgress(entry) && entry.seq === cursor + i + 1)
  )
}

type Usage = { amountE8: number; released: boolean }
export type ReviewReport = {
  parent: Usage
  items: (Usage & { step: string; agentId: string; version: number; state: string; result?: string })[]
}
export function isReviewReport(value: ReviewReport) {
  const usage = (item: Usage) =>
    !!item && typeof item.released === 'boolean' && Number.isSafeInteger(item.amountE8) && item.amountE8 >= 0
  if (!value || !usage(value.parent) || !Array.isArray(value.items) || value.items.length > 4) return false
  const seen = new Set<string>()
  for (const item of value.items) {
    if (!usage(item) || !id(item.agentId) || !positive(item.version) || !id(item.step) || seen.has(item.step))
      return false
    seen.add(item.step)
    if (item.state === 'done') {
      if (!item.released || !['通过', '不通过', '无法核实'].includes(item.result ?? '')) return false
    } else if (
      !['running', 'waiting', 'aborted'].includes(item.state) ||
      item.result !== undefined ||
      (item.state !== 'running' && !item.released)
    )
      return false
  }
  return true
}

type Frame =
  | { name: 'reset'; seq: number; job: JobSummary }
  | { name: 'progress'; data: Progress }
  | { name: 'answer'; data: AnswerSnapshot }

/** Progress has durable ids. An answer always replaces a snapshot of a single attempt. */
export function progressFrame(part: string, job: string): Frame | undefined {
  const fields = new Map<string, string>()
  for (const line of part.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue
    const split = line.indexOf(':')
    const key = line.slice(0, split)
    if (split < 0 || fields.has(key)) throw Error('进度消息字段异常')
    fields.set(key, line.slice(split + 1).trimStart())
  }
  if (!fields.size) return
  const event = fields.get('event')
  const data = JSON.parse(fields.get('data') ?? 'null')
  if (event === 'answer' && !fields.has('id') && isSnapshot(data)) return { name: 'answer', data }
  const seq = Number(fields.get('id'))
  if (positive(seq) && String(seq) === fields.get('id')) {
    if (event === 'reset' && isJob(data) && data.jobId === job) return { name: 'reset', seq, job: data }
    if (isProgress(data) && data.type === event && data.seq === seq) return { name: 'progress', data }
  }
  throw Error('进度与当前任务不符，请重新加载')
}
