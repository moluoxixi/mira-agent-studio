import type { UIMessage } from 'ai'
import type { JobDetail } from '@mira/contracts/jobs/platform'
import type { JobSummary } from '@mira/contracts/platform'
import { activeJob, submitJob, type Submission } from '../tasks/public.ts'
import { replay, type LiveEvents } from './liveEvents.ts'
import { readRounds, readSession } from './sessionHistory.ts'

export type SessionMessage = UIMessage<
  never,
  {
    tool: { name: string; state: string }
    waiting: string
    actions: JobDetail
  }
>

export function sessionMessages(
  job: JobDetail,
  live?: { state: string; message?: SessionMessage },
): SessionMessage[] {
  const parts: SessionMessage['parts'] = []
  const message = live?.message
  // A corrected snapshot starts a new text part. Only the latest part is authoritative.
  const current =
    message?.role === 'assistant' && message.id === job.attemptId
      ? message.parts.findLast((part) => part.type === 'text')
      : undefined
  const text = current?.text ?? job.answer?.text
  if (job.tool) parts.push({ type: 'data-tool', data: { name: job.tool, state: live?.state ?? job.state } })
  if (text) parts.push({ type: 'text', text, state: !live && job.answer?.finished ? 'done' : 'streaming' })
  else if (live) parts.push({ type: 'data-waiting', data: live.state })
  parts.push({ type: 'data-actions', data: job })
  return [
    { id: job.jobId + ':user', role: 'user', parts: [{ type: 'text', text: job.text }] },
    { id: job.attemptId, role: 'assistant', parts },
  ]
}

export function createConversation(
  flow: LiveEvents & {
    current: () => JobDetail | undefined
    input: (text: string) => Submission
    accepted: (job: JobSummary) => void
  },
) {
  const lifetime = new AbortController()
  const { signal } = lifetime
  const active = (request?: AbortSignal) => (request ? AbortSignal.any([request, signal]) : signal)
  return {
    signal,
    close: () => lifetime.abort(),
    read: (jobId: string) => readSession(jobId, signal),
    rounds: (sessionId: string, request: AbortSignal) => readRounds(sessionId, active(request)),
    async submit(text: string, request?: AbortSignal) {
      const sending = active(request)
      const job = await submitJob(flow.input(text), sending)
      if (!sending.aborted) flow.accepted(job)
    },
    resume(request: AbortSignal) {
      const job = flow.current()
      return job && activeJob(job.state) ? replay(job, flow, active(request)) : null
    },
  }
}
