import { platformApi as paths } from './api.ts'
import { checked, endpoint, rows, moment } from '../governance/public.ts'
import { yuan } from '../usage/public.ts'
import { PlatformError } from '../../../utils/request/platform.ts'

const header = { jobId: 'string', agentId: 'string', version: 'number', state: 'string' } as const
const shape = {
  ...header,
  submissionId: 'string',
  basisId: 'string',
  grantId: 'string',
  grantRevision: 'number',
  attemptId: 'string',
  segments: 'array',
} as const
const inspect = endpoint(paths.trace, shape)
const search = endpoint(paths.search, { items: 'array', more: 'boolean' })
const download = endpoint(paths.traceExport, { exportId: 'string', summary: 'object' })
const invalid = () => new PlatformError(502, 'BAD_RESPONSE')
const identifier = (id: string) => /^[\w-]{1,96}$/.test(id)

export const segmentLabels: Record<string, string> = {
  attempt: '处理尝试',
  runtime: '运行记录',
  model: '模型调用',
  delivery: '回答交付',
  knowledge: '知识引用',
  mcp: '企业工具（MCP）',
  collaboration: '协作',
  billing: '费用',
  incident: '治理告警',
  notice: '通知',
}

export async function searchTrace(kind: string, value: string, after?: string, signal?: AbortSignal) {
  const response = await search({ kind, value, after }, signal)
  const items = rows(response.items, { ...header, updatedMs: 'number' })
  if (
    items.length > 50 ||
    (response.more && items.length !== 50) ||
    items.some(
      (item, index) =>
        !identifier(item.jobId) ||
        !identifier(item.agentId) ||
        item.updatedMs <= 0 ||
        item.version <= 0 ||
        (kind === 'job' && item.jobId !== value) ||
        item.jobId <= (items[index - 1]?.jobId ?? after ?? ''),
    )
  )
    throw invalid()
  return { items, more: response.more }
}

function parse(input: unknown, jobId: string) {
  const data = checked(input, shape)
  if (
    data.jobId !== jobId ||
    data.version <= 0 ||
    data.grantRevision <= 0 ||
    !/^[\w-]+$/.test(data.state) ||
    ![data.jobId, data.agentId, data.attemptId, data.basisId, data.submissionId, data.grantId].every(
      identifier,
    )
  )
    throw invalid()
  const remaining = new Set(Object.keys(segmentLabels))
  const segments = rows(data.segments, { kind: 'string', status: 'string', items: 'array' }).map(
    (section) => {
      if (
        !remaining.delete(section.kind) ||
        !['included', 'restricted', 'unused'].includes(section.status) ||
        (section.status === 'included') !== section.items.length > 0
      )
        throw invalid()
      const items = rows(section.items, {
        id: 'string',
        state: 'string',
        related: 'string?',
        kind: 'string?',
        ordinal: 'number?',
        version: 'number?',
        atMs: 'number?',
        maximumE8: 'number?',
        actualE8: 'number?',
      })
      for (const item of items) {
        if (
          !identifier(item.id) ||
          !/^[-a-zA-Z0-9_]+$/.test(item.state) ||
          (item.related != null && !identifier(item.related)) ||
          (item.kind != null && !/^[a-zA-Z0-9_.-]{1,128}$/.test(item.kind)) ||
          (item.ordinal ?? 1) < 1 ||
          (item.version ?? 1) < 1 ||
          (item.atMs ?? 1) < 1
        )
          throw invalid()
        if (section.kind === 'billing') {
          if (
            !/^[0-9a-f]{64}$/.test(item.id) ||
            item.maximumE8 == null ||
            item.maximumE8 < 0 ||
            (item.actualE8 ?? 0) < 0 ||
            (item.state === 'settled') !== (item.actualE8 != null)
          )
            throw invalid()
        } else if (item.maximumE8 != null || item.actualE8 != null) throw invalid()
      }
      return { ...section, items }
    },
  )
  if (
    remaining.size ||
    !segments.find((s) => s.kind === 'attempt')?.items.some((item) => item.id === data.attemptId)
  )
    throw invalid()
  return { ...data, segments }
}
export async function taskTrace(jobId: string, signal?: AbortSignal) {
  return parse(await inspect({ jobId }, signal), jobId)
}
export async function exportTrace(input: object) {
  const { jobId } = checked(input, { jobId: 'string' })
  const result = await download(input)
  if (!identifier(result.exportId)) throw invalid()
  return { exportId: result.exportId, summary: parse(result.summary, jobId) }
}

export type TaskTrace = Awaited<ReturnType<typeof taskTrace>>
type Segment = TaskTrace['segments'][number]
const labels: Record<string, string> = {
  queued: '排队中',
  scheduled: '已预约',
  running: '执行中',
  succeeded: '已完成',
  failed: '失败',
  rejected: '已拒绝',
  cancelled: '已取消',
  waiting: '待办理',
  needs_input: '待补充',
  confirm: '待确认',
  ready: '已就绪',
  interaction_required: '待授权',
  enterprise_pending: '等待企业回执',
  receipt: '已收到回执',
  unknown: '待核对',
  pending: '待处理',
  active: '有效',
  held: '已预留',
  settled: '已结算',
  sent: '已发送',
  released: '已释放',
  closed: '已关闭',
  completed: '已完成',
  unread: '未读',
  read: '已读',
  assigned: '已交接',
  resolved: '已办结',
  open: '待处理',
  delivered: '已送达',
  declined: '已拒绝',
  missing: '原编号待核',
  sending: '投递中',
  prepared: '待投递',
  received: '已接收',
  aborted: '已中止',
  accepted: '已受理',
  committed: '已提交',
  consumed: '已使用',
  confirmed: '已确认',
  success: '成功',
  done: '已完成',
}
const names: Record<string, string> = {
  reminder: '站内提醒',
  enterprise: '企业提醒',
  inbox: '站内待办',
  purchase: '采购',
  reserve: '预留',
  ship: '发货',
  tool: '企业办理',
  'job.unknown': '任务结果待核实',
  'job.enterprise_pending': '等待企业回执',
  'meter.pending': '计费待核实',
  'log.gap': '记录缺失',
  'budget.threshold': '达到预警线',
  'budget.limit': '达到预算上限',
}
export function sectionTitle(section: Segment) {
  const status =
    section.status === 'restricted'
      ? '当前无查看权限'
      : section.status === 'unused'
        ? '未参与'
        : section.items.length + ' 条'
  return segmentLabels[section.kind] + ' · ' + status
}
export function itemText(section: Segment, item: Segment['items'][number]) {
  const parts: string[] = []
  if (item.ordinal) parts.push('第 ' + item.ordinal + ' 次')
  if (item.kind) parts.push(section.kind === 'model' ? item.kind : (names[item.kind] ?? item.kind))
  if (item.version) parts.push('版本 ' + item.version)
  parts.push(labels[item.state] ?? item.state)
  if (item.atMs) parts.push(moment(item.atMs))
  if (item.maximumE8 != null) parts.push('预留 ¥' + yuan(item.maximumE8))
  if (item.actualE8 != null) parts.push('实付 ¥' + yuan(item.actualE8))
  const related: Record<string, string> = {
    mcp: '企业原单',
    runtime: '处理尝试',
    model: '处理尝试',
    incident: '追踪编号',
    notice: '治理事项',
    knowledge: '引用记录',
  }
  if (item.related) parts.push((related[section.kind] ?? '关联编号') + ' ' + item.related)
  return parts.join(' · ')
}
export function summaryText({ exportId, summary }: Awaited<ReturnType<typeof exportTrace>>) {
  return [
    '导出编号 ' + exportId,
    '任务 ' + summary.jobId + ' · ' + (labels[summary.state] ?? summary.state),
    '助手 ' + summary.agentId + ' · 版本 ' + summary.version,
    '受理号 ' + summary.submissionId,
    '授权 ' + summary.grantId + ' · 第 ' + summary.grantRevision + ' 版',
    '使用依据 ' + summary.basisId,
    '当前处理尝试 ' + summary.attemptId,
    ...summary.segments.flatMap((section) => [
      '',
      sectionTitle(section),
      ...section.items.map((item) => item.id + ' · ' + itemText(section, item)),
    ]),
  ].join('\n')
}
