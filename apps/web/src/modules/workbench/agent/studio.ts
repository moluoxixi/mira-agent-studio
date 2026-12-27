import type {
  AgentConfiguration,
  AgentSample,
  DraftContent,
  EditorOptions,
} from '@mira/contracts/agent-studio'

export const fieldNames: Record<string, string> = {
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
    delivery: 'whole',
    ...(preferred ? { model: { id: preferred.id, version: preferred.version } } : {}),
    ...(environment ? { environmentId: environment.environmentId } : {}),
  }
}
export function runReason(draft: DraftContent, options: EditorOptions, dirty: boolean) {
  const { config } = draft
  if (!draft.revision || dirty) return '先保存当前修改，再按已保存的修订操作'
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
    [fieldNames.model]: c.model && resource(c.model),
    [fieldNames.environmentId]: c.environmentId,
    [fieldNames.delivery]: c.delivery && { stream: '流式', whole: '整段' }[c.delivery],
    [fieldNames.execution]:
      c.execution && { answer: '直接回答', auto: '自动', flow: '固定流程' }[c.execution],
    [fieldNames.prompt]: c.prompt,
    [fieldNames.soul]: c.soul && resource(c.soul),
    [fieldNames.tools]: c.tools?.map(toolLabel).join('、'),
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
