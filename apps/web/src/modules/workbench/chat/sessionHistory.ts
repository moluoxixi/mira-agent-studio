import { can } from '../../../utils/request/platform.ts'
import { platformJobs, readJob } from '../tasks/public.ts'

export async function readSession(jobId: string, signal: AbortSignal) {
  if (!can('jobs.read')) throw Error('当前身份无法读取会话详情')
  const job = await readJob(jobId, signal)
  return { job, previous: await readRounds(job.sessionId, signal) }
}

export async function readRounds(sessionId: string, signal: AbortSignal) {
  if (!can('jobs.list')) return []
  return (await platformJobs({ sessionId }, signal))
    .filter((item) => item.sessionId === sessionId)
    .sort((a, b) => a.round - b.round)
}
