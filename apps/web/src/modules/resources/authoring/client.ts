import type { ResourceCommand } from '@mira/contracts/operations'
import { isJob, type AgentPath, type JobSummary } from '@mira/contracts/platform'
import { isJobFile, type JobDetail, type JobFile } from '@mira/contracts/jobs/platform'
import { post, PlatformError } from '../../../utils/request/platform'
import { intakeApi, siteApi } from './api'
import {
  frameBody,
  readFrame,
  readManifest,
  readIntakeReport,
  readSite,
  type Edit,
  type Intake,
  type IntakeReport,
  type ReportAction,
  type Site,
  type SourceFile,
} from './manifest'

export async function listIntakes() {
  const reply = await post(intakeApi.list)
  if (!Array.isArray(reply.items)) throw new PlatformError(502, 'BAD_RESPONSE')
  return reply.items.map(readManifest)
}

export async function createIntake(requestId: string, agent: AgentPath, text: string, lookup = false) {
  const { agentId, basisId, version } = agent
  const saved = readManifest(
    lookup
      ? await post(intakeApi.check, { creationRequestId: requestId })
      : await post(intakeApi.create, { requestId, agentId, basisId, version, expectedRevision: 0, text }),
  )
  if (saved.agentId !== agentId || saved.basisId !== basisId || saved.version !== version)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return saved
}

function checkIntake(input: unknown, prior: Intake, added: SourceFile[] = []) {
  const saved = readManifest(input)
  if (
    saved.intakeId !== prior.intakeId ||
    saved.agentId !== prior.agentId ||
    saved.basisId !== prior.basisId ||
    saved.version !== prior.version ||
    saved.revision < prior.revision ||
    (saved.revision === prior.revision &&
      (added.length || saved.count !== prior.count || saved.jobId !== prior.jobId)) ||
    [...prior.items, ...added].some(
      (x) =>
        !saved.items.some((f) => f.fileId === x.fileId && f.position === x.position && x.digest === f.digest),
    )
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return saved
}

export async function inspectIntake(prior: Intake) {
  return checkIntake(await post(intakeApi.check, { intakeId: prior.intakeId }), prior)
}
export async function inspectUpload(intakeId: string, uploadRequestId: string, digest: string) {
  const file = await post<JobFile>(intakeApi.check, { intakeId, uploadRequestId, digest })
  if (!isJobFile(file) || file.digest !== digest) throw new PlatformError(502, 'BAD_RESPONSE')
  return file.fileId
}
export async function uploadBatch(requestId: string, prior: Intake, items: SourceFile[]) {
  const { intakeId, revision: expectedRevision } = prior
  return checkIntake(
    await post(intakeApi.upload, { requestId, intakeId, expectedRevision, items }),
    prior,
    items,
  )
}
export async function confirmIntake(requestId: string, prior: Intake) {
  const { intakeId, revision: expectedRevision, manifestDigest } = prior
  const saved = checkIntake(
    await post(intakeApi.confirm, { requestId, intakeId, expectedRevision, manifestDigest }),
    prior,
  )
  if (saved.state !== 'confirmed' || saved.manifestDigest !== prior.manifestDigest)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return saved
}

export async function inspectReport(job: JobDetail, signal: AbortSignal) {
  return readIntakeReport(await post(intakeApi.check, { jobId: job.jobId }, signal), job)
}

export async function reportAction(
  requestId: string,
  report: IntakeReport,
  operation: ReportAction,
  signal: AbortSignal,
) {
  const { jobId, revision: expectedRevision, evidenceDigest } = report
  const result = await post<JobSummary>(
    intakeApi.confirm,
    { jobId, requestId, expectedRevision, evidenceDigest, operation },
    signal,
  )
  if (
    !isJob(result) ||
    result.jobId !== jobId ||
    result.revision !== expectedRevision + 1 ||
    result.state !== (operation === 'approve' ? 'waiting' : 'queued')
  )
    throw Error('未确认报表处理结果，请刷新原任务核对')
}

export async function listSites() {
  const reply = await post(siteApi.list)
  if (!Array.isArray(reply.items)) throw Error('网页清单不完整，请刷新')
  return reply.items.map(readSite)
}
export async function previewSite(command: ResourceCommand, { siteId, version }: Site) {
  return readFrame(await post(siteApi.preview, { ...command, siteId, version }), siteId, version)
}
export async function readLiveSite(siteId: string, version: number, signal?: AbortSignal, html?: string) {
  // Without Web Crypto, compare the full frame as on the first read.
  const check = html !== undefined && !!globalThis.crypto?.subtle
  const result = await post(siteApi.read, { siteId, version, ...(check ? { checkOnly: true } : {}) }, signal)
  if (check) {
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html))
    signal?.throwIfAborted()
    const digest = Array.from(new Uint8Array(bytes), (x) => x.toString(16).padStart(2, '0')).join('')
    if (result.htmlDigest !== digest || 'html' in result) throw new PlatformError(502, 'BAD_RESPONSE')
  }
  const page = readFrame(check ? { ...result, html } : result, siteId, version)
  if (page.liveVersion !== version) throw Error('页面已换版，请重新打开')
  return page
}
function savedSite(input: unknown, site?: Site, state: 'pending' | 'draft' = 'draft') {
  const result = readSite(input)
  if (
    (site && result.siteId !== site.siteId) ||
    !result.jobId ||
    result.state !== state ||
    result.revision !== (site?.revision ?? 0) + 1 ||
    result.version !== (site?.version ?? 0) + (state === 'draft' ? 1 : 0)
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return result
}
export type InputPage = { jobId: string; title: string; sku: string; html: string }
export async function saveSite(command: ResourceCommand, form: InputPage, site?: Site) {
  const siteId = site?.siteId
  const request = { ...form, ...command, siteId, expectedRevision: site?.revision ?? 0 }
  const result = savedSite(await post(siteApi.save, request), site)
  if (result.jobId !== form.jobId || result.sku !== form.sku || result.title !== form.title)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return result
}
function identity(command: ResourceCommand, site: Site) {
  return { siteId: site.siteId, ...command, expectedRevision: site.revision }
}
export async function publishSite(command: ResourceCommand, site: Site) {
  return savedSite(
    await post(siteApi.publish, { ...identity(command, site), version: site.version }),
    site,
    'pending',
  )
}
function decision(site: Site, result: Record<string, unknown>) {
  if (
    !site.revision ||
    result.siteId !== site.siteId ||
    result.revision !== site.revision + 1 ||
    result.version !== site.version
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return { siteId: site.siteId }
}
export async function reviewSite(command: ResourceCommand, site: Site, approve: boolean) {
  const result = await post(siteApi.review, { ...identity(command, site), approve })
  if (result.state !== (approve ? 'published' : 'draft')) throw new PlatformError(502, 'BAD_RESPONSE')
  return decision(site, result)
}
export async function withdrawSite(command: ResourceCommand, site: Site) {
  const result = await post(siteApi.withdraw, identity(command, site))
  if (result.liveVersion != null) throw new PlatformError(502, 'BAD_RESPONSE')
  return decision(site, result)
}
export async function lookupStock(command: ResourceCommand, { siteId, version, sku }: Site) {
  const value = await post<{ sku: string; quantity: number }>(siteApi.query, {
    ...command,
    siteId,
    version,
    fields: ['sku', 'quantity'],
  })
  if (value.sku !== sku || !Number.isSafeInteger(value.quantity)) throw new PlatformError(502, 'BAD_RESPONSE')
  return value
}

export type EditorModel = { id: string; version: number; model: string; state: string }
export async function editModels() {
  const result = await post<{ items: EditorModel[] }>(siteApi.models)
  if (
    !Array.isArray(result.items) ||
    result.items.some((s) => !s.id || !s.model || !Number.isSafeInteger(s.version))
  )
    throw Error('可用模型列表不完整')
  return result.items.filter((m) => m.state === 'enabled')
}
export async function editSite(
  command: ResourceCommand,
  site: Site,
  instruction: string,
  environmentId: string,
  model: EditorModel,
) {
  const result = await post<Edit>(siteApi.edit, {
    ...identity(command, site),
    instruction,
    environmentId,
    modelId: model.id,
    modelVersion: model.version,
  })
  if (
    typeof result.editId !== 'string' ||
    !result.editId ||
    typeof result.title !== 'string' ||
    !result.title ||
    result.sample !== true ||
    result.siteId !== site.siteId ||
    !Number.isSafeInteger(result.expiresAt)
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  frameBody(result.html)
  return result
}
export async function commitEdit(command: ResourceCommand, site: Site, editId: string) {
  return savedSite(await post(siteApi.commit, { ...identity(command, site), editId }), site)
}
export async function restoreDraft(command: ResourceCommand, site: Site, version: number) {
  return savedSite(await post(siteApi.restore, { ...identity(command, site), version }), site)
}
