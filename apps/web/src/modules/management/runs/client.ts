import { platformApi as paths } from './api.ts'
import { checked, endpoint } from '../governance/public.ts'
import { isJob, type JobSummary } from '@mira/contracts/platform'
import { PlatformError } from '../../../utils/request/platform.ts'

const list = endpoint(paths.list, { items: 'array' })
const detail = endpoint(paths.read, {
  jobId: 'string',
  sessionId: 'string',
  agentId: 'string',
  version: 'number',
  basisId: 'string',
  round: 'number',
  revision: 'number',
  updatedMs: 'number',
  attemptId: 'string',
  state: 'string',
  text: 'string',
  answer: 'object?',
})
const events = endpoint(paths.events, {
  items: 'array',
  lastSeq: 'number',
  terminal: 'boolean',
  reset: 'boolean?',
})
const invalid = () => new PlatformError(502, 'BAD_RESPONSE')

export async function listJobs() {
  const data = await list()
  return data.items.map((item) => {
    if (!item || typeof item !== 'object' || !isJob(item as JobSummary)) throw invalid()
    return item as JobSummary
  })
}

export async function readJob(jobId: string) {
  const data = await detail({ jobId })
  const answer =
    data.answer && checked(data.answer, { text: 'string', updatedMs: 'number', attemptId: 'string' })
  if (
    !isJob(data) ||
    data.jobId !== jobId ||
    (data.state === 'succeeded' && !answer) ||
    (answer && (answer.attemptId !== data.attemptId || data.state !== 'succeeded'))
  )
    throw invalid()
  return { ...data, answer }
}

export async function jobHistory(jobId: string, after = 0) {
  const data = await events({ jobId, after_seq: after })
  const items = data.items.map((item, index) => {
    const event = checked(item, { seq: 'number', occurredMs: 'number', type: 'string', attemptId: 'string' })
    if (event.seq !== after + index + 1 || event.seq > data.lastSeq) throw invalid()
    return event
  })
  return { ...data, items }
}
