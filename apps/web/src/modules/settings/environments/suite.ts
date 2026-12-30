import type { RuntimeRecheck } from '@mira/contracts/execution'
const combinations = { E1: 'aliyun/codex', E2: 'aliyun/dsh', E3: 'fast/codex', E4: 'fast/dsh' } as const
type SuiteId = keyof typeof combinations
export type Suite = {
  suiteId: SuiteId
  provider: 'aliyun' | 'fast'
  engine: 'codex' | 'dsh'
  revision: number
  sequence?: number
  checkNo?: number
  expiresAt?: number
  recheck: RuntimeRecheck
  timeoutSeconds: number
  saveReserveSeconds: number
  idleDestroySeconds: number
  evidence: 'unverified' | 'simulated' | 'expired' | 'withdrawn'
  published: boolean
  canBind: boolean
}
export type Binding = Pick<Suite, 'suiteId' | 'revision' | 'sequence' | 'checkNo'> & { environmentId: string }
export type Catalog = { rehearsal: boolean; suites: Suite[]; bindings: Binding[] }
export type CheckpointState = 'empty' | 'confirmed' | 'pending' | 'gap'

export function checkpointLabel(state: CheckpointState, head: number) {
  if (Number.isSafeInteger(head) && head >= 0) {
    if (state === 'empty' && head === 0) return '尚无确认版本'
    if (state === 'confirmed' && head > 0) return `V${head} 已确认`
    if (state === 'pending') return `V${head + 1} 待核对，收尾后再继续`
    if (state === 'gap')
      return head
        ? `V${head + 1} 存在缺口，V${head} 已保留，不自动恢复。请先核对原任务。`
        : 'V1 存在缺口，请核对原任务或新建会话。'
  }
  throw Error('无法确认工作区版本，请重新加载')
}
export const providers = { aliyun: '阿里云', fast: 'Fast' }
export const engines = { codex: 'Codex', dsh: 'DeepSeek Harness' }
export const proofs = {
  unverified: '未核验',
  simulated: '仅演练',
  expired: '验证已过期',
  withdrawn: '已撤回',
}

export function checkSuite(s: Suite) {
  const { timeoutSeconds: t, saveReserveSeconds: r, idleDestroySeconds: i } = s
  if (![t, r, i].every(Number.isSafeInteger)) return '请按整秒填写运行时限、保存预留和空闲保留时间'
  if (t > 86400 || t < 2) return '请将运行时限设为 2 至 86400 秒'
  if (s.provider === 'fast' && t < 60) return 'Fast 运行时限至少为 60 秒'
  if (r < 1 || r >= t) return '请预留至少 1 秒保存工作区，并确保预留时间小于运行时限'
  if (s.provider === 'fast' && i !== 0) return 'Fast 结束后必须销毁实例，请将空闲保留设为 0 秒'
  if (i < 0 || i > 86400) return '请将空闲保留时间设为 0 至 86400 秒'
  return false
}

const recheckReasons = {
  create: '请发起本地演练，核验保存和销毁。',
  running: '演练已排队或正在运行，请等节点收尾后刷新。',
  restore: '首轮已销毁，请发起跨节点恢复演练。',
  ready: '跨节点恢复已验证。可重发同一修订，原绑定不恢复。',
  blocked: '证明已失效，请重新配置并核对运行环境。',
}

export function suiteReason(s: Suite, rehearsal: boolean) {
  if (s.recheck !== 'none') return recheckReasons[s.recheck]
  if (s.published) return ''
  if (s.evidence === 'withdrawn' || s.evidence === 'expired') return '已撤回或过期，请重新配置和验证新版本'
  if (s.provider === 'aliyun') return '尚未实联，需获准后完成云端运行及销毁恢复验证'
  return rehearsal ? '请先配置并发布本地演练套件' : '需核验双节点 Fast 运行与销毁恢复证据'
}

export function publishReason(s: Suite, rehearsal: boolean) {
  if (s.published) return '此修订已发布，调整配置并保存新修订后可再次发布'
  if (!s.revision) return '请先保存一份配置'
  if (!rehearsal) return '需先取得现场核验结果，演练配置无法发布到生产环境'
  if (s.expiresAt !== undefined && s.expiresAt <= Date.now()) return '检查已过期，请重新演练后再发布'
  if (
    s.provider === 'fast' &&
    s.evidence === 'withdrawn' &&
    s.recheck === 'ready' &&
    s.checkNo &&
    s.checkNo > 1 &&
    s.sequence &&
    s.expiresAt
  )
    return false
  if (s.provider !== 'fast' || s.evidence !== 'simulated')
    return suiteReason(s, rehearsal) || '需重新配置并取得适用的验证结果'
  return false
}

export function suiteChange(s: Suite) {
  const { suiteId, revision: expectedRevision, timeoutSeconds, saveReserveSeconds, idleDestroySeconds } = s
  return { suiteId, expectedRevision, timeoutSeconds, saveReserveSeconds, idleDestroySeconds }
}

function integerAtLeast(n: unknown, minimum: number) {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= minimum
}

export function suiteSnapshot(s: Suite) {
  if (
    !s ||
    combinations[s.suiteId] !== s.provider + '/' + s.engine ||
    !integerAtLeast(s.revision, 0) ||
    !integerAtLeast(s.sequence, 0) ||
    !integerAtLeast(s.checkNo, s.recheck === 'ready' ? 2 : s.revision ? 1 : 0) ||
    !integerAtLeast(s.expiresAt, 0) ||
    typeof s.recheck !== 'string' ||
    (s.recheck !== 'none' &&
      (!Object.hasOwn(recheckReasons, s.recheck) ||
        s.provider !== 'fast' ||
        !s.sequence ||
        s.evidence !== 'withdrawn')) ||
    typeof s.published !== 'boolean' ||
    s.canBind !== s.published ||
    typeof s.evidence !== 'string' ||
    !Object.hasOwn(proofs, s.evidence) ||
    checkSuite(s) ||
    (s.published && (!s.revision || s.provider !== 'fast' || s.evidence !== 'simulated'))
  )
    throw Error('环境配置与核验结果不匹配，请刷新后重试')
  return s
}

export function runtimeBindings(value: unknown) {
  const catalog = value as Pick<Catalog, 'rehearsal' | 'bindings'>
  if (!catalog || typeof catalog.rehearsal !== 'boolean' || !Array.isArray(catalog.bindings))
    throw Error('环境目录不完整，请重新加载')
  for (const item of catalog.bindings) {
    if (
      !item ||
      !catalog.rehearsal ||
      (item.suiteId !== 'E3' && item.suiteId !== 'E4') ||
      typeof item.environmentId !== 'string' ||
      !item.environmentId ||
      !integerAtLeast(item.revision, 1) ||
      ((item.sequence !== undefined || item.checkNo !== undefined) &&
        (!integerAtLeast(item.sequence, 1) || !integerAtLeast(item.checkNo, 1)))
    )
      throw Error('绑定与已发布环境不一致，请重新加载')
  }
  return catalog.bindings
}

export function runtimeCatalog(value: unknown) {
  const catalog = value as Catalog
  const bindings = runtimeBindings(value)
  if (
    !Array.isArray(catalog.suites) ||
    catalog.suites.length !== 4 ||
    new Set(catalog.suites.map((s) => suiteSnapshot(s).suiteId)).size !== 4 ||
    (!catalog.rehearsal && catalog.suites.some((s) => s.published || s.evidence === 'simulated'))
  )
    throw Error('环境目录不完整，请重新加载')
  for (const item of bindings) {
    const latest = catalog.suites.find((s) => s.suiteId === item.suiteId)
    if (
      !latest ||
      item.revision > latest.revision ||
      (item.revision === latest.revision &&
        (latest.sequence ?? 0) > 1 &&
        (item.sequence !== latest.sequence || item.checkNo !== latest.checkNo)) ||
      (item.revision === latest.revision && !latest.canBind)
    )
      throw Error('绑定与已发布环境不一致，请重新加载')
  }
  return catalog
}
