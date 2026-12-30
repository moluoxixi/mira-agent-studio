import type { ResourceCommand } from '@mira/contracts/operations'
import type { RuntimeCheckRequest, RuntimeCheckReceipt } from '@mira/contracts/execution'
import { PlatformError, post } from '../../../utils/request/platform'
import { runtimePaths } from './api'
import {
  checkpointLabel,
  runtimeBindings,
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

export async function environmentBindings() {
  return runtimeBindings(await post(runtimePaths.catalog, { view: 'bindings' }))
}

export async function saveEnvironment(command: ResourceCommand, s: Suite) {
  const receipt = await post<Suite>(runtimePaths.configure, { ...command, ...suiteChange(s) })
  try {
    suiteSnapshot(receipt)
  } catch {
    throw new PlatformError(502, 'BAD_RESPONSE')
  }
  if (receipt.suiteId !== s.suiteId || receipt.revision !== s.revision + 1)
    throw new PlatformError(502, 'BAD_RESPONSE')
  return receipt
}

type Publication = Pick<Suite, 'suiteId' | 'revision' | 'sequence' | 'checkNo'>

function receiptPin(s: Publication) {
  return s.sequence === undefined || s.checkNo === undefined
    ? {}
    : { expectedSequence: s.sequence, expectedCheck: s.checkNo }
}

export async function checkEnvironment(command: ResourceCommand, s: Suite) {
  if (
    (s.suiteId !== 'E3' && s.suiteId !== 'E4') ||
    !s.checkNo ||
    !s.sequence ||
    (s.recheck !== 'create' && s.recheck !== 'restore') ||
    s.evidence !== 'withdrawn'
  )
    throw Error('请刷新环境目录，核对可演练的修订和步骤')
  const body: RuntimeCheckRequest = {
    ...command,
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
    throw new PlatformError(502, 'BAD_RESPONSE')
  return result
}

export async function publishEnvironment(command: ResourceCommand, s: Publication, publish: boolean) {
  const result = await post(publish ? runtimePaths.publish : runtimePaths.withdraw, {
    ...command,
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
    throw new PlatformError(502, 'BAD_RESPONSE')
}

export async function bindEnvironment(command: ResourceCommand, s: Suite, environmentId: string) {
  const result = await post<Binding>(runtimePaths.bind, {
    ...command,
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
    throw new PlatformError(502, 'BAD_RESPONSE')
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
