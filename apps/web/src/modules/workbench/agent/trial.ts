import { isTrialFrame, isAgentReview, type AgentReview, type TrialResult } from '@mira/contracts/agent-studio'
import { PlatformError, post, trialStream } from '../../../utils/request/platform.ts'
import { agentEndpoints } from './api.ts'
import type { DraftChange } from './client.ts'

function check(valid: unknown): asserts valid {
  if (!valid) throw new PlatformError(502, 'BAD_RESPONSE')
}

type Check = {
  draftRevision: number
  sampleRevision: number
  delivery: string
  missingRequired: number
  needsTrial: boolean
  verified: boolean
  review?: AgentReview
}

export async function trialStatus(key: Omit<DraftChange, 'requestId'>, signal: AbortSignal) {
  const data = await post<Check>(agentEndpoints.agents + 'readiness', key, signal)
  check(
    data.draftRevision === key.expectedRevision &&
      ['whole', 'stream'].includes(data.delivery) &&
      Number.isSafeInteger(data.sampleRevision) &&
      data.sampleRevision >= 0 &&
      Number.isSafeInteger(data.missingRequired) &&
      data.missingRequired >= 0 &&
      typeof data.needsTrial === 'boolean' &&
      typeof data.verified === 'boolean' &&
      !(data.needsTrial && data.verified) &&
      (!data.missingRequired || data.needsTrial),
  )
  if (data.review !== undefined)
    check(
      isAgentReview(data.review) &&
        data.review.agentId === key.agentId &&
        data.review.draftId === key.draftId &&
        data.review.draftRevision === key.expectedRevision &&
        ['approved', 'pending'].includes(data.review.state),
    )
  return data
}

export async function testDraft(
  change: DraftChange,
  test: ({ question: string } | { sampleId: string }) & { delivery?: 'stream' | 'whole' },
  signal: AbortSignal,
  progress: (result: TrialResult, confirming: boolean) => void,
) {
  let current: TrialResult | undefined
  let received = false
  for await (const raw of trialStream(agentEndpoints.trial, { ...change, ...test }, signal)) {
    const lines = raw.split(/\r?\n/)
    check(lines.length === 2 && lines[1].startsWith('data: '))
    const frame: unknown = JSON.parse(lines[1].slice(6))
    check(isTrialFrame(frame) && lines[0] === 'event: ' + frame.type)
    if (frame.type === 'error') throw new PlatformError(409, frame.code)
    if (frame.type === 'result') {
      const result = frame.result
      // A replay can consist solely of the already committed result.
      if (current) {
        check(result.runId === current.runId && result.delivery === current.delivery)
        if (result.answer !== undefined) check(received && result.answer === current.answer)
      }
      return result
    }
    if (frame.type === 'started') {
      check(!current && (!test.delivery || frame.delivery === test.delivery))
      current = { runId: frame.runId, delivery: frame.delivery, state: 'pending' }
      progress(current, false)
      continue
    }
    check(current && !received && current.runId === frame.runId)
    if (frame.type === 'snapshot') check(current.delivery === 'stream')
    current = { ...current, answer: frame.answer }
    received = frame.type === 'receipt'
    progress(current, received)
    if (frame.type === 'receipt') {
      const ack = await post(
        agentEndpoints.agents + 'trialReceipt',
        { runId: frame.runId, receiptId: frame.receiptId },
        signal,
      )
      check(ack.runId === frame.runId && ack.received === true)
    }
  }
  throw new PlatformError(502, 'BAD_RESPONSE')
}
