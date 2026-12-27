import { post, requestId, PlatformError } from '../../../utils/request/platform.ts'
import { receiptPaths } from './api.ts'
import type { ToolBinding } from '@mira/contracts/tool-binding'
import type { JobSummary } from '@mira/contracts/platform'
import { businessSummaryLabel, isListedJob, purchaseLabels, validJobRegistration } from './enterprise.ts'
type Job = {
  jobId: string
  agentId: string
  state: string
  revision: number
  tool?: string
  registration?: ToolBinding
  cancelReadyRead?: true
  callId?: string
  files?: { fileId: string }[]
  reviewPending?: boolean
  purchaseStep?: string
  retryable?: boolean
  staffId?: string
  operationId?: string
  text?: string
  updatedMs: number
}
export type BusinessJob = Job & { tool: string }
export type Receipt = {
  id: string
  jobId: string
  tool: string
  status: string
  revision: number
  operationId?: string
  receiptId?: string
  step?: string
  businessStatus?: string
  url?: string
  args?: Record<string, unknown>
  result?: Record<string, unknown>
}
const invalid = () => new PlatformError(502, 'BAD_RESPONSE')
const isTool = (row: Job): row is BusinessJob =>
  !!row?.tool && validJobRegistration(row) && typeof row.jobId === 'string' && Number.isInteger(row.revision)
export async function businessJobs() {
  const data = await post<{ items: JobSummary[] }>(receiptPaths.list)
  if (!Array.isArray(data.items) || !data.items.every(isListedJob)) throw invalid()
  return data.items.filter((row): row is JobSummary & { tool: string } => !!row.tool)
}
export async function businessJob(jobId: string, caseId?: string) {
  if (caseId) {
    const row = await post<{ staffId: string; jobId: string; caseId: string; purchase: Job }>(
      receiptPaths.case,
      { caseId },
    )
    if (
      !isTool(row.purchase) ||
      row.purchase.tool !== 'purchase_fulfillment' ||
      row.jobId !== row.purchase.jobId ||
      row.caseId !== caseId ||
      !row.staffId
    )
      throw invalid()
    return { ...row.purchase, staffId: row.staffId }
  }
  const item = await post<Job>(receiptPaths.read, { jobId })
  if (!isTool(item) || item.jobId !== jobId) throw Error('当前任务没有可办理的业务步骤。')
  return item
}
async function receipt(action: 'prepare' | 'confirm' | 'dispatch' | 'continue' | 'receipt', input: object) {
  const reply = await post<Receipt>(receiptPaths[action], input)
  if (
    !reply.id ||
    !reply.jobId ||
    !businessSummaryLabel(reply.tool) ||
    (reply.tool === 'purchase_fulfillment' && !Object.hasOwn(purchaseLabels, reply.step ?? '')) ||
    typeof reply.status !== 'string' ||
    !Number.isInteger(reply.revision)
  )
    throw invalid()
  return reply
}
export async function readReceipt(input: { id: string } | { operationId: string } | { receiptId: string }) {
  if (Object.keys(input).length !== 1) throw invalid()
  const value = await receipt('receipt', input).catch((error) => {
    if (error instanceof PlatformError && error.code === 'RECEIPT_AUTHORITY_UNAVAILABLE')
      throw Error('暂时无法核对企业查单权限，回执已隐藏。连接恢复后请按原号查询，无需再次提交。')
    throw error
  })
  if (
    ('id' in input
      ? value.id !== input.id
      : 'receiptId' in input
        ? value.receiptId !== input.receiptId
        : value.operationId !== input.operationId) ||
    (value.receiptId !== undefined &&
      (typeof value.receiptId !== 'string' || !/^[a-z0-9_-]{1,96}$/i.test(value.receiptId))) ||
    !value.args ||
    Array.isArray(value.args) ||
    typeof value.args !== 'object'
  )
    throw invalid()
  return value
}
export async function prepareCall(job: BusinessJob, args: Record<string, unknown>) {
  const value = await receipt('prepare', {
    requestId: requestId(),
    jobId: job.jobId,
    step: job.tool === 'purchase_fulfillment' ? job.purchaseStep : 'stock',
    ordinal: 1,
    tool: job.tool,
    args,
  })
  if (
    value.jobId !== job.jobId ||
    value.tool !== job.tool ||
    (job.tool === 'purchase_fulfillment' && value.step !== job.purchaseStep)
  )
    throw invalid()
  return value
}
export async function actOnReceipt(item: Receipt, action: 'confirm' | 'reject' | 'dispatch' | 'continue') {
  const decision = action === 'confirm' || action === 'reject'
  const data = await receipt(decision ? 'confirm' : action, {
    requestId: requestId(),
    id: item.id,
    expectedRevision: item.revision,
    ...(decision ? { decision: action } : {}),
  })
  if (data.id !== item.id || data.jobId !== item.jobId || data.tool !== item.tool) throw invalid()
  return data
}
export async function resumeJob(job: BusinessJob, receiptOnly: boolean) {
  const result = await post<Job>(receiptPaths.resume, {
    jobId: job.jobId,
    requestId: requestId(),
    expectedRevision: job.revision,
    receiptOnly,
  })
  if (result.jobId !== job.jobId || !result.state) throw invalid()
  return result
}

export async function purchaseCommand(job: BusinessJob, action: 'retry' | 'finish', caseId?: string) {
  if (job.tool !== 'purchase_fulfillment' || (!caseId && action !== 'retry')) throw invalid()
  const path = caseId
    ? action === 'retry'
      ? receiptPaths.staffRetry
      : receiptPaths.staffFinish
    : receiptPaths.retry
  const result = await post<Job>(path, {
    jobId: job.jobId,
    requestId: requestId(),
    expectedRevision: job.revision,
    ...(caseId ? { caseId } : {}),
  })
  if (result.jobId !== job.jobId || !result.state) throw invalid()
  return result
}
