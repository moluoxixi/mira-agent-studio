import type { RuntimeCheckRequest, RuntimeCheckReceipt } from '@mira/contracts/execution'
import { post } from '../../../utils/request/platform'
import { runtimePaths } from './api'
import {
  checkpointLabel,
  runtimeCatalog,
  suiteChange,
  suiteSnapshot,
  type Binding,
  type CheckpointState,
  type Suite,
} from './suite'

export async function environmentCatalog(signal?: AbortSignal) {
  return runtimeCatalog(await post(runtimePaths.catalog, {}, signal))
}

export async function saveEnvironment(requestId: string, s: Suite) {
  const saved = suiteSnapshot(await post<Suite>(runtimePaths.configure, { requestId, ...suiteChange(s) }))
  if (saved.suiteId !== s.suiteId || saved.revision !== s.revision + 1)
    throw Error('未能核对新的环境修订，请刷新目录')
  return saved
}

type Publication = Pick<Suite, 'suiteId' | 'revision' | 'sequence' | 'checkNo'>

function receiptPin(s: Publication) {
  return s.sequence === undefined || s.checkNo === undefined
    ? {}
    : { expectedSequence: s.sequence, expectedCheck: s.checkNo }
}

export async function checkEnvironment(requestId: string, s: Suite) {
  if (
    (s.suiteId !== 'E3' && s.suiteId !== 'E4') ||
    !s.checkNo ||
    !s.sequence ||
    (s.recheck !== 'create' && s.recheck !== 'restore') ||
    s.evidence !== 'withdrawn'
  )
    throw Error('请刷新环境目录，核对可演练的修订和步骤')
  const body: RuntimeCheckRequest = {
    requestId,
    suiteId: s.suiteId,
    expectedRevision: s.revision,
    expectedSequence: s.sequence,
    expectedCheck: s.checkNo,
    phase: s.recheck,
  }
  const result = await post<RuntimeCheckReceipt>(runtimePaths.check, body)
  if (
    !result.jobId ||
    typeof result.jobId !== 'string' ||
    result.suiteId !== s.suiteId ||
    result.revision !== s.revision ||
    result.sequence !== s.sequence ||
    result.phase !== s.recheck ||
    result.checkNo !== s.checkNo + (s.recheck === 'create' ? 1 : 0)
  )
    throw Error('未能核对本次检查，请刷新环境目录')
  return result
}

export async function publishEnvironment(requestId: string, s: Publication, publish: boolean) {
  const result = await post(publish ? runtimePaths.publish : runtimePaths.withdraw, {
    requestId,
    suiteId: s.suiteId,
    expectedRevision: s.revision,
    ...receiptPin(s),
  })
  if (
    result.suiteId !== s.suiteId ||
    result.revision !== s.revision ||
    result.published !== publish ||
    (s.sequence !== undefined && result.sequence !== s.sequence + 1)
  )
    throw Error('发布状态不明确，请刷新环境目录')
}

export async function bindEnvironment(requestId: string, s: Suite, environmentId: string) {
  const result = await post<Binding>(runtimePaths.bind, {
    requestId,
    suiteId: s.suiteId,
    expectedRevision: s.revision,
    ...receiptPin(s),
    environmentId,
  })
  if (
    result.suiteId !== s.suiteId ||
    result.revision !== s.revision ||
    result.environmentId !== environmentId
  )
    throw Error('环境绑定结果不一致，请先核对目录')
  return result
}

export const resourceStates = {
  creating: '申请中',
  active: '运行中',
  custody: '已保留，云端状态未确认',
  cleaning: '清理中',
  pending: '待核对',
  released: '已释放',
}
export type Inventory = {
  resources: {
    resourceKey: string
    allocationId: string
    state: keyof typeof resourceStates
    ownerEpoch: number
    expiresAt: number | null
    holdUntil: number | null
    revision: number
  }[]
  workspaces: {
    workspaceId: string
    suiteId: Suite['suiteId']
    revision: number
    writerEpoch: number
    headVersion: number
    checkpointState: CheckpointState
  }[]
}
export async function inspectEnvironment(signal?: AbortSignal) {
  const result = await post<Inventory>(runtimePaths.inspect, {}, signal)
  if (
    !Array.isArray(result.resources) ||
    !Array.isArray(result.workspaces) ||
    result.resources.some(
      (v) =>
        typeof v.resourceKey !== 'string' ||
        !Object.hasOwn(resourceStates, v.state) ||
        !Number.isInteger(v.ownerEpoch),
    ) ||
    result.workspaces.some((v) => typeof v.workspaceId !== 'string' || !Number.isInteger(v.writerEpoch))
  )
    throw Error('运行记录不完整，请重新加载')
  for (const disk of result.workspaces) checkpointLabel(disk.checkpointState, disk.headVersion)
  return result
}
