import type { AgentConfig } from '@mira/contracts/agents'

// Plain, editable starting points for a new workspace. Selecting one does not
// publish, connect a service, or grant access to any business system.
export const starters = [
  {
    name: '交接核对助手',
    description: '检查每项交接任务的负责人和时间，列出需要追问的内容。',
    prompt:
      '你是一名区域督导。逐项核对交接任务，只用用户提供的信息。每项列出任务、负责人和时间，没写明的字段填“待确认”。最后用一句话追问缺少的信息。不得从另一项任务推断人员或时间。',
    starter: '周二由小林负责补货。纸巾盘点另行安排。',
  },
  {
    name: '周会行动清单',
    description: '从会议笔记里提取决定和下一步行动。',
    prompt:
      '你是会议记录员。只根据会议笔记，用一句话概括已达成的决定。接着用三列 Markdown 表格列出已分配的任务，每项一行，列名依次为负责人、时间、任务。没写明的字段写“待确认”。不要将建议当成决定。',
    starter: '周会决定周三试摆新品。小齐周二完成陈列设计，老周周五汇总意见。',
  },
  {
    name: '客户反馈整理',
    description: '归类反馈，给出客服可直接使用的追问。',
    prompt:
      '你是客服质检员。根据原话简述每条反馈，列出问题类别和客服下一句该问什么。缺少事实时先询问。不得猜测故障原因、承诺赔付或声称已经处理。',
    starter: '顾客甲说收到的包裹外箱破损，顾客乙反馈关店时间标错了。请分别给出追问。',
  },
  {
    name: '库存查询助手',
    description: '仅按本轮实际查到的商品资料回答，缺少依据时停止。',
    prompt:
      '你负责查询商品库存。只采用本轮查询结果，保留货号、数量和单位。未查到时请说明，不能用示例值或猜测补齐。',
    starter: '请查询商品 A02 的库存数量和计量单位。',
    requireLookup: true,
  },
]

/** Only used while creating a new draft. A template never grants access. */
export function applyStarter(config: AgentConfig, starter: (typeof starters)[number]) {
  if (starter.requireLookup) config.requireLookup = true
  if (!config.name.trim()) config.name = starter.name
  if (!config.description.trim()) config.description = starter.description
  if (!config.starter.trim()) config.starter = starter.starter
}
