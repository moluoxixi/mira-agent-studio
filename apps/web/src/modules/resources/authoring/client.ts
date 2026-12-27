import { isJob, type AgentPath, type JobSummary } from '@mira/contracts/platform'
import { isJobFile, type JobDetail, type JobFile } from '@mira/contracts/jobs/platform'
import { post } from '../../../utils/request/platform'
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
  if (!Array.isArray(reply.items)) throw Error('材料清单不完整，请刷新')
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
    throw Error('清单与选定的助手不匹配')
  return saved
}

function checkIntake(input: unknown, intakeId: string) {
  const result = readManifest(input)
  if (result.intakeId !== intakeId) throw Error('清单已变化，请重新核对')
  return result
}

export async function inspectIntake(intakeId: string) {
  return checkIntake(await post(intakeApi.check, { intakeId }), intakeId)
}
export async function inspectUpload(intakeId: string, uploadRequestId: string, digest: string) {
  const file = await post<JobFile>(intakeApi.check, { intakeId, uploadRequestId, digest })
  if (!isJobFile(file) || file.digest !== digest) throw Error('无法确认原件版本，请重新核对清单')
  return file.fileId
}
export async function uploadBatch(requestId: string, prior: Intake, items: SourceFile[]) {
  const { intakeId, revision: expectedRevision } = prior
  const saved = checkIntake(
    await post(intakeApi.upload, { requestId, intakeId, expectedRevision, items }),
    intakeId,
  )
  if (
    items.some(
      (x) =>
        !saved.items.some((f) => f.fileId === x.fileId && f.position === x.position && x.digest === f.digest),
    )
  )
    throw Error('上传的原件未全部入册，请重新核对')
  return saved
}
export async function confirmIntake(requestId: string, prior: Intake) {
  const { intakeId, revision: expectedRevision, manifestDigest } = prior
  const saved = checkIntake(
    await post(intakeApi.confirm, { requestId, intakeId, expectedRevision, manifestDigest }),
    intakeId,
  )
  if (saved.state !== 'confirmed' || saved.manifestDigest !== prior.manifestDigest)
    throw Error('无法核对任务与清单，请重新查看清单')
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
export async function previewSite(requestId: string, { siteId, version }: Site) {
  return readFrame(await post(siteApi.preview, { requestId, siteId, version }), siteId, version)
}
export async function readLiveSite(siteId: string, version: number, signal?: AbortSignal) {
  const page = readFrame(await post(siteApi.read, { siteId, version }, signal), siteId, version)
  if (page.liveVersion !== version) throw Error('页面已换版，请重新打开')
  return page
}
function savedSite(input: unknown, siteId?: string) {
  const result = readSite(input)
  if (siteId && result.siteId !== siteId) throw Error('网页已变更，请刷新后重试')
  return result
}
export type InputPage = { jobId: string; title: string; sku: string; html: string }
export async function saveSite(requestId: string, form: InputPage, site?: Site) {
  const siteId = site?.siteId
  const request = { ...form, requestId, siteId, expectedRevision: site?.revision ?? 0 }
  return savedSite(await post(siteApi.save, request), siteId)
}
function identity(requestId: string, site: Site) {
  return { siteId: site.siteId, requestId, expectedRevision: site.revision }
}
export async function publishSite(requestId: string, site: Site) {
  return savedSite(
    await post(siteApi.publish, { ...identity(requestId, site), version: site.version }),
    site.siteId,
  )
}
function decision(site: Site, result: Record<string, unknown>) {
  if (
    !site.revision ||
    result.siteId !== site.siteId ||
    result.revision !== site.revision + 1 ||
    result.version !== site.version
  )
    throw Error('网页处理回执与所选版本不一致，请刷新清单')
  return { siteId: site.siteId }
}
export async function reviewSite(requestId: string, site: Site, approve: boolean) {
  const result = await post(siteApi.review, { ...identity(requestId, site), approve })
  if (result.state !== (approve ? 'published' : 'draft')) throw Error('网页审核状态不明确，请刷新清单')
  return decision(site, result)
}
export async function withdrawSite(requestId: string, site: Site) {
  const result = await post(siteApi.withdraw, identity(requestId, site))
  if (result.liveVersion != null) throw Error('网页版仍在发布，请先核对当前版本')
  return decision(site, result)
}
export async function lookupStock(requestId: string, { siteId, version, sku }: Site) {
  const value = await post<{ sku: string; quantity: number }>(siteApi.query, {
    requestId,
    siteId,
    version,
    fields: ['sku', 'quantity'],
  })
  if (value.sku !== sku || !Number.isSafeInteger(value.quantity))
    throw Error('库存结果与页面商品不一致，请重新核对')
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
  requestId: string,
  site: Site,
  instruction: string,
  environmentId: string,
  model: EditorModel,
) {
  const result = await post<Edit>(siteApi.edit, {
    ...identity(requestId, site),
    instruction,
    environmentId,
    modelId: model.id,
    modelVersion: model.version,
  })
  if (
    !result.editId ||
    result.sample !== true ||
    result.siteId !== site.siteId ||
    !Number.isSafeInteger(result.expiresAt)
  )
    throw Error('候选网页缺少必要信息，请重新核对')
  frameBody(result.html)
  return result
}
export async function commitEdit(requestId: string, site: Site, editId: string) {
  return savedSite(await post(siteApi.commit, { ...identity(requestId, site), editId }), site.siteId)
}
export async function restoreDraft(requestId: string, site: Site, version: number) {
  return savedSite(await post(siteApi.restore, { ...identity(requestId, site), version }), site.siteId)
}
