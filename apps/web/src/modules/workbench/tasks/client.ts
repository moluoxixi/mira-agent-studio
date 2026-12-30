import { isJob, type JobSummary } from '@mira/contracts/platform'
import { jobStream, PlatformError, post, principal, requestId } from '../../../utils/request/platform.ts'
import {
  confirmedRoute,
  type FirstTurn,
  isJobFile,
  type JobFile,
  progressFrame,
  isProgressPage,
  isJobDetail,
  isReviewReport,
  type ReviewReport,
  type JobDetail,
  type ProgressPage,
} from '@mira/contracts/jobs/platform'
import { jobLabel } from './status.ts'
import { jobEndpoints } from './api.ts'
import { isListedJob, validJobRegistration } from '../../management/business/public.ts'

export async function platformJobs(query?: { view: 'home' } | { sessionId: string }, signal?: AbortSignal) {
  const result = await post<{ items: JobSummary[] }>(jobEndpoints.list, query, signal)
  if (!Array.isArray(result.items) || !result.items.every(isListedJob)) throw Error('任务清单不完整')
  return result.items
}

async function prepareUpload(file: File) {
  const extracted = /\.(pdf|xlsx|docx)$/i.test(file.name)
    ? await (await import('../../../utils/files/extract.ts')).extractFile(file)
    : undefined
  const bytes = new Uint8Array(await file.arrayBuffer())
  const block = 384 * 1024
  const chunks = []
  for (let p = 0; p < bytes.length; p += block) {
    const data = bytes.subarray(p, p + block)
    let binary = ''
    for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192))
    chunks.push(btoa(binary))
  }
  return { name: file.name, mediaType: file.type || 'application/octet-stream', chunks, extracted }
}

export async function uploadJobFile(file: File, key: string = requestId(), expectedDigest?: string) {
  if (!file.size || file.size > 10 * 1024 * 1024) throw Error('请选择非空文件，单份上限为 10 MB')
  const initial = principal.value
  const payload = await prepareUpload(file).catch((error: unknown) => {
    if (error instanceof DOMException || error instanceof TypeError)
      throw Error(file.name + ' 无法读取或提取正文，请重新选择附件')
    throw error
  })
  if (!initial || initial !== principal.value) throw Error('账号或空间已切换，请重新选择附件')
  const result = await post<JobFile>(jobEndpoints.upload, { requestId: key, ...payload })
  if (
    !isJobFile(result) ||
    result.name !== payload.name ||
    result.mediaType !== payload.mediaType ||
    result.size !== file.size ||
    (expectedDigest !== undefined && result.digest !== expectedDigest)
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return result.fileId
}

export type Submission = {
  submissionId: string
  text: string
  fileIds?: string[]
  citationIds?: string[]
  due?: number
  needsInput?: boolean
  tool?: import('@mira/contracts/tool-binding').ToolBinding
} & ({ sessionId: string; expectedRound: number } | (FirstTurn & { recipient?: string }))

export async function submitJob(input: Submission, signal?: AbortSignal) {
  if (
    'recipient' in input &&
    ('sessionId' in input ||
      !input.selection?.fields.includes('deliver') ||
      input.selection.targetKind !== 'space' ||
      !/^[\w-]{1,96}$/.test(input.recipient ?? '') ||
      input.tool ||
      input.needsInput ||
      input.citationIds?.length ||
      input.fileIds?.length)
  )
    throw Error('请核对收件人和当前交付条件')
  if (!('sessionId' in input) && !confirmedRoute(input, input.selection))
    throw Error('请先核对当前助手版本与使用条件')
  const job = await post<JobSummary & { selection?: unknown }>(jobEndpoints.submit, input, signal)
  if (
    !isJob(job) ||
    ('sessionId' in input
      ? job.sessionId !== input.sessionId || job.round !== input.expectedRound + 1
      : job.agentId !== input.agentId ||
        job.basisId !== input.basisId ||
        job.version !== input.selection.version ||
        job.round !== 1 ||
        !confirmedRoute(input, job.selection))
  )
    throw Error('提交回执不一致，请在任务中心核对')
  return job
}

export async function readJob(jobId: string, signal?: AbortSignal) {
  const job = await post<JobDetail>(jobEndpoints.read, { jobId }, signal)
  if (!isJobDetail(job) || job.jobId !== jobId || !validJobRegistration(job))
    throw Error('任务详情不完整，请刷新核对')
  return job
}

export async function progressPage(jobId: string, after = 0, signal?: AbortSignal, stateOnly = false) {
  const input = { jobId, after_seq: after, ...(stateOnly ? { stateOnly } : {}) }
  const page = await post<ProgressPage>(jobEndpoints.events, input, signal)
  if (!isProgressPage(page, jobId, after)) throw Error('任务进度缺失，请从头重新加载')
  return page
}

export async function* watchJob(jobId: string, after: number, signal: AbortSignal, stateOnly = false) {
  for await (const part of jobStream(jobEndpoints.stream(jobId), after, signal, stateOnly)) {
    const frame = progressFrame(part, jobId)
    if (!frame) continue
    if (frame.name === 'progress') {
      if (frame.data.seq <= after) continue
      if (frame.data.seq !== after + 1) throw Error('任务进度缺失，请重新加载')
      after = frame.data.seq
    } else if (frame.name === 'reset') after = frame.seq
    yield frame
  }
}

export async function jobFile(jobId: string, file: JobFile, signal: AbortSignal) {
  const response = await post<JobFile & { chunks: string[] }>(
    jobEndpoints.download,
    { jobId, fileId: file.fileId },
    signal,
  )
  if (
    !isJobFile(response) ||
    response.fileId !== file.fileId ||
    response.size !== file.size ||
    response.digest !== file.digest ||
    response.name !== file.name ||
    !Array.isArray(response.chunks) ||
    response.chunks.length > 32
  )
    throw Error('原件版本已改变，请刷新后核对')
  const value = new Uint8Array(file.size)
  let offset = 0
  for (const chunk of response.chunks) {
    if (typeof chunk !== 'string' || !chunk.length || chunk.length > 524288) throw Error('原件分段不完整')
    const part = Uint8Array.from(atob(chunk), (char) => char.charCodeAt(0))
    if (offset + part.length > value.length) throw Error('原件长度不一致')
    value.set(part, offset)
    offset += part.length
  }
  const bytes = await crypto.subtle.digest('SHA-256', value)
  const digest = Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
  if (offset !== value.length || file.digest !== digest) throw Error('原件校验失败，请重新获取')
  return new Blob([value], { type: 'application/octet-stream' })
}

export async function transcript(job: JobDetail, signal: AbortSignal) {
  type Turn = { jobId: string; version: number; round: number; state: string; text: string; answer?: string }
  const result = await post<{ sessionId: string; items: Turn[] }>(
    jobEndpoints.archive,
    { jobId: job.jobId },
    signal,
  )
  if (
    result.sessionId !== job.sessionId ||
    !Array.isArray(result.items) ||
    result.items.length !== job.round ||
    result.items.at(-1)?.jobId !== job.jobId
  )
    throw Error('会话轮次已变化，请重新核对')
  return result.items
    .map((turn, i) => {
      if (
        !turn ||
        turn.round !== i + 1 ||
        turn.version !== job.version ||
        typeof turn.text !== 'string' ||
        !['succeeded', 'failed', 'rejected', 'cancelled'].includes(turn.state) ||
        (turn.state === 'succeeded' ? typeof turn.answer !== 'string' : turn.answer !== undefined)
      )
        throw Error('会话记录不完整')
      return (
        '第 ' +
        turn.round +
        ' 轮 · 版本 ' +
        turn.version +
        ' · ' +
        jobLabel(turn.state) +
        '\n\n提问\n' +
        turn.text +
        (turn.answer === undefined ? '' : '\n\n回答\n' + turn.answer)
      )
    })
    .join('\n\n——\n\n')
}

export type JobAction = 'cancel' | 'retry' | 'supply' | 'resume'
export async function jobCommand(
  job: JobSummary,
  op: JobAction,
  key: string,
  extra: { text?: string; receiptOnly?: boolean } = {},
) {
  const updated = await post<JobSummary>(jobEndpoints.commands + op, {
    jobId: job.jobId,
    requestId: key,
    expectedRevision: job.revision,
    ...extra,
  })
  if (
    !isJob(updated) ||
    updated.jobId !== job.jobId ||
    updated.revision <= job.revision ||
    (op === 'cancel' && job.cancelReadyRead && (!isListedJob(updated) || updated.state !== 'cancelled'))
  )
    throw Error('未确认任务的新状态，请刷新核对')
  return updated
}

export async function reviewSteps(jobId: string) {
  const result = await post<ReviewReport>(jobEndpoints.steps, { jobId })
  if (!isReviewReport(result)) throw Error('协作记录不完整')
  return result
}
