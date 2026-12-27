import type { AgentBrief } from '@mira/contracts/agent-brief'
import type { ToolAction } from '@mira/contracts/tool-policy'
import type {
  AgentConfiguration,
  AgentSample,
  DraftContent,
  EditorOptions,
} from '@mira/contracts/agent-studio'

export const fieldNames: Record<string, string> = {
  brief: '交付与限制',
  model: '模型',
  environmentId: '运行环境',
  delivery: '回答方式',
  execution: '执行方式',
  prompt: '角色指令',
  soul: 'Soul 角色',
  tools: '业务工具',
  skills: '技能',
  knowledgeRevision: '知识库',
  collaborators: '协作助手',
}

export function newConfig(options: EditorOptions): AgentConfiguration {
  const preferred = options.models.find((item) => item.preferred)
  const environment = options.environments.find((item) => item.preferred)
  return {
    execution: 'answer',
    tools: [],
    delivery: 'whole',
    ...(preferred ? { model: { id: preferred.id, version: preferred.version } } : {}),
    ...(environment ? { environmentId: environment.environmentId } : {}),
  }
}
export function runReason(draft: DraftContent, options: EditorOptions, dirty: boolean) {
  const { config } = draft
  if (!draft.revision || dirty) return '先保存当前修改，再按已保存的修订操作'
  if (config.brief?.questions.length) return '还有待确认问题，请核对并加入交付说明后再保存'
  if (config.brief?.schedule === 'pending') return '当前不支持定时调度，请先确认手动运行并保存'
  if (!config.prompt?.trim() && !config.soul) return '请填写角色指令或选择已发布的 Soul 角色'
  if (
    !config.model ||
    !options.models.some((row) => row.id === config.model?.id && row.version === config.model?.version)
  )
    return '请先选择一个获准试跑的模型版本'
  if (
    !config.environmentId ||
    !options.environments.some((row) => row.environmentId === config.environmentId)
  )
    return '请先选择当前空间已发布且获准使用的运行环境'
  if (!config.execution || !config.delivery) return '请同时选择执行方式和回答方式'
  return ''
}
export function sampleIssue(items: AgentSample[]) {
  if (items.length > 100) return '题集最多 100 道题'
  if (items.some((item) => !item.question.trim() || !item.contains.trim()))
    return '请补齐每道题的问题和预期片段'
  return ''
}
function describe({ title, config: c }: DraftContent, toolLabel: (name: string) => string) {
  const resource = (row: { id: string; version: number }) => row.id + ' · v' + row.version
  return {
    名称: title,
    创建来源: c.brief && c.brief.source.creationId + ' · 第 ' + c.brief.source.batch + ' 批',
    交付说明: c.brief?.instructions,
    预期读者: c.brief?.recipient && c.brief.recipient.actor + ' · 成员修订 ' + c.brief.recipient.epoch,
    待确认问题: c.brief?.questions.join('、'),
    执行时间: c.brief && (c.brief.schedule === 'manual' ? '手动运行' : '调度待确认'),
    禁止操作:
      c.brief && [c.brief.forbidden, ...c.brief.restrictions.map(limitLabel)].filter(Boolean).join('、'),
    [fieldNames.model]: c.model && resource(c.model),
    [fieldNames.environmentId]: c.environmentId,
    [fieldNames.delivery]: c.delivery && { stream: '流式', whole: '整段' }[c.delivery],
    [fieldNames.execution]:
      c.execution && { answer: '直接回答', auto: '自动', flow: '固定流程' }[c.execution],
    [fieldNames.prompt]: c.prompt,
    [fieldNames.soul]: c.soul && resource(c.soul),
    [fieldNames.tools]: c.tools
      .map(
        (t) =>
          toolLabel(t.name) +
          ' · ' +
          t.serviceId +
          ' v' +
          t.version +
          ' · ' +
          t.purpose +
          ' · ' +
          t.fields.join('、') +
          ' · ' +
          t.forbidden.join('、') +
          ' · 授权 ' +
          t.grantRevision +
          ' · 策略 ' +
          t.policy.revision,
      )
      .join('；'),
    [fieldNames.skills]: c.skills?.map(resource).join('、'),
    [fieldNames.knowledgeRevision]: c.knowledgeRevision && '修订 ' + c.knowledgeRevision,
    [fieldNames.collaborators]: c.collaborators
      ?.map(
        (row) =>
          row.agentId +
          ' · v' +
          row.version +
          ' · ' +
          (row.required ? '必经' : '可选') +
          (row.inventory ? ' · 库存回执' : '') +
          ' · 授权 ' +
          row.basisId,
      )
      .join('\n'),
  }
}
export function draftDifferences(
  mine: DraftContent,
  saved: DraftContent,
  toolLabel: (name: string) => string,
) {
  const left = describe(mine, toolLabel),
    right = describe(saved, toolLabel)
  return Object.keys(left).flatMap((name) => {
    const a = left[name] || '未设置',
      b = right[name] || '未设置'
    return a === b ? [] : [{ name, mine: a, saved: b }]
  })
}

export function limitLabel(action: ToolAction) {
  return {
    'stock.submit': '提交出库',
    'stock.cancel': '撤回出库',
    'stock.read': '查询库存',
    'stock.receipt': '查询回执',
    'procurement.fulfill': '履行采购',
  }[action]
}
export function answerBrief(brief: AgentBrief, question: string, value: string) {
  const answer = value.trim()
  if (!answer || !brief.questions.includes(question)) return false
  const instructions = [brief.instructions, question + ' ' + answer].filter(Boolean).join('\n')
  if (instructions.length > 2000) return false
  brief.instructions = instructions
  brief.questions = brief.questions.filter((q) => q !== question)
  return true
}
export function mergeBrief(local: AgentBrief, remote: AgentBrief): AgentBrief {
  return {
    ...local,
    source: remote.source,
    forbidden: remote.forbidden,
    restrictions: [...new Set([...remote.restrictions, ...local.restrictions])],
    questions: [...new Set([...local.questions, ...remote.questions])],
  }
}

const reasons: Record<string, string> = {
  unconfirmed: '需求尚未确认',
  missing: '本次没有匹配到已授权版本',
  definition: '缺少业务对象、输出或范围',
  input: '缺少上游输入',
  cycle: '步骤间存在循环依赖',
  forbidden: '与禁令冲突',
  manual: '不允许手填替代',
  source: '来源不符',
  scope: '空间或范围不符',
  action: '业务动作或影响不符',
  grain: '数据对象或粒度不符',
  vocabulary: '词表版本不符',
  freshness: '数据时效不满足',
  count: '数据量不足',
  output: '输出字段不完整',
  meaning: '字段含义不一致',
  unit: '缺少适用的单位换算',
  access: '本次未获绑定权',
  pagination: '来源尚未覆盖完整结果',
  evidence: '缺少可信来源证据',
  budget: '超过费用上限或余额',
  limit: '组合尚未查全，请缩小范围',
  review: '写入操作需要另行审核',
  alternative: '已有其他同类选项入选',
}
export function matchReason(code: string) {
  return Object.hasOwn(reasons, code) ? reasons[code] : '请重新核对该步骤的业务条件'
}
