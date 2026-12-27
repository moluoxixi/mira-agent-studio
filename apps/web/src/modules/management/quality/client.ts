import { platformApi as paths } from './api.ts'
import { endpoint, rows } from '../governance/public.ts'
import { PlatformError } from '../../../utils/request/platform.ts'

const list = endpoint(paths.list, { items: 'array' })
const result = { caseId: 'string', revision: 'number', state: 'string' } as const

export const submitFeedback = endpoint(paths.submit, result)
export const reviewFeedback = endpoint(paths.review, result)
export const createSample = endpoint(paths.retest, {
  ...result,
  scope: 'string',
  modelAuthorized: 'boolean',
  sampleId: 'string',
})
export const runSample = endpoint(paths.run, {
  ...result,
  version: 'number',
  sampleId: 'string',
  promotable: 'boolean',
})
const history = endpoint(paths.history, {
  ...result,
  originalVersion: 'number',
  attemptId: 'string',
  basisId: 'string',
  score: 'number?',
  decision: 'string?',
  promotable: 'boolean',
  runs: 'array',
  rule: 'string?',
  question: 'string?',
  expected: 'string?',
})

export async function feedbackHistory(caseId: string) {
  const data = await history({ caseId })
  const runs = rows(data.runs, {
    version: 'number',
    state: 'string',
    targetJobId: 'string?',
    modelId: 'string',
    modelVersion: 'number',
    environmentId: 'string',
    environmentRevision: 'number',
    createdMs: 'number',
  })
  if (
    data.caseId !== caseId ||
    data.promotable ||
    data.originalVersion < 1 ||
    (data.score != null && (data.score < 0 || data.score > 100)) ||
    (data.state === 'sample_created' &&
      (!data.expected ||
        !data.question ||
        !data.rule ||
        !['receipt-v1', 'citation-v1'].includes(data.rule) ||
        data.decision !== 'confirmed')) ||
    (data.state !== 'sample_created' && runs.length > 0) ||
    new Set(runs.map((run) => run.version)).size !== runs.length ||
    runs.some(
      (run) =>
        run.version < 1 ||
        run.modelVersion < 1 ||
        run.environmentRevision < 1 ||
        (run.state === 'pending'
          ? !run.targetJobId || !/^[A-Za-z0-9_-]{1,96}$/.test(run.targetJobId)
          : run.targetJobId !== undefined) ||
        !['pending', 'matched', 'deviation'].includes(run.state),
    )
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return { ...data, runs }
}

export function retestTargets(
  jobs: { jobId: string; version: number }[],
  runs: Awaited<ReturnType<typeof feedbackHistory>>['runs'],
) {
  const versions = new Set(runs.map((run) => run.version))
  // Pending runs keep their original job, even after it falls out of the recent task list.
  const targets = runs.flatMap(({ targetJobId, version, state }) =>
    state === 'pending' && targetJobId ? [{ jobId: targetJobId, version, pending: true }] : [],
  )
  for (const { jobId, version } of jobs) {
    if (versions.has(version)) continue
    versions.add(version)
    targets.push({ jobId, version, pending: false })
  }
  return targets
}

export async function listFeedback(jobId: string) {
  return rows((await list({ jobId })).items, {
    ...result,
    attemptId: 'string',
    category: 'string',
    version: 'number',
    createdMs: 'number',
  })
}
