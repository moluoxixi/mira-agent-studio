import type { AgentConfig } from '@mira/contracts/agents'
import type { Skill } from '@mira/contracts/skills'
import type { Space } from '@mira/domain/types'
import type { Member } from '@mira/contracts/identity'
import { sampleServices } from '../../modules/mcp/public.ts'
import { uid } from '@mira/runner/guards'

const skillData = [
  [
    '交接记录整理',
    'handover',
    '将交接事项按负责人、时间、任务整理成表格。',
    '仅输出三列 Markdown 表格。每件事独立一行。遇到“另行安排”或“待定”，此项未写的负责人和时间都填“待确认”。绝不从上一项复制。\n示例输入：小周 今晚 补饮料，货架整理另行安排。\n| 负责人 | 时间 | 任务 |\n| --- | --- | --- |\n| 小周 | 今晚 | 补饮料 |\n| 待确认 | 待确认 | 货架整理 |',
  ],
  [
    '巡店问题归类',
    'store-review',
    '按问题类别和影响范围整理巡店发现。',
    '准确引用原文中的现场发现，按商品陈列、卫生、安全、服务分类。只呈现有记录的分类，不猜测缺少的数据。',
  ],
  [
    '行动项提取',
    'action-items',
    '提取可跟进的任务、责任和时间节点。',
    '列出具体可执行的下一步。提到负责人或截止时间时原样保留。未提供的标记为待确认。',
  ],
  [
    '卖点提炼',
    'product-copy',
    '把商品特点转换成顾客容易理解的卖点。',
    '把每个可验证的产品特征转换为使用场景与顾客价值。避免绝对化措辞，不虚构销量、折扣或功效。',
  ],
  [
    '简明写作',
    'plain-writing',
    '保留关键信息，去掉重复和空泛表述。',
    '先写结论，每段只讲一件事。尽量使用短句和具体动作。',
  ],
  [
    '反馈分类',
    'feedback',
    '将用户意见归纳为主题并标出优先级。',
    '逐条区分意见、表扬、投诉。合并相同问题并保留出现次数，最后列出需要优先处理的事项。',
  ],
]
const examples: [
  string,
  string,
  string,
  string,
  number[],
  number[],
  boolean,
  Pick<AgentConfig, 'requireLookup'>?,
][] = [
  [
    '门店交接助手',
    '整理交接记录，提取负责人、时间和待办事项，生成清晰的交接清单。',
    '你是门店交接助手，只根据原文整理任务，不能补充未提及的人员或日期。',
    '小李明早补牛奶，纸巾盘点另行安排。',
    [0],
    [],
    true,
  ],
  [
    '巡店报告分析师',
    '归纳巡店问题，结合门店规范给出整改建议和跟进行动。',
    '你是区域督导。请根据巡店记录整理发现与行动建议。有相关制度时注明来源和版本。',
    '巡店发现价签缺失、货架有灰尘，交接本没有复核人。请整理整改建议。',
    [1, 2],
    [0],
    true,
  ],
  [
    '新品文案助手',
    '提炼商品核心卖点，生成适合社群和朋友圈的新品推广文案。',
    '你是零售品牌文案，提供生动但克制的中文文案。先给标题，再给 80 字内正文。',
    '新品低糖乌龙茶，500ml，冷泡工艺，帮我写一条社群文案。',
    [3, 4],
    [],
    false,
  ],
  [
    '会议纪要助手',
    '梳理会议讨论，提取核心结论、决策事项与后续行动计划。',
    '你是会议秘书，分为会议结论和后续行动两部分整理笔记。',
    '周会决定周三试摆新品，阿宁负责陈列，周五由小林汇总反馈。',
    [2, 4],
    [],
    true,
  ],
  [
    '商品资料助手',
    '根据商品编码查询基础信息和陈列分区，快速解答门店问题。',
    '你是商品资料员。只能根据随本次消息提供的示例查询结果回答。若无结果，引导用户在输入框下方选择商品资料查询操作，输入 A01 或 A02。',
    '请告诉我商品 A01 的名称和陈列分区。',
    [],
    [1],
    true,
    { requireLookup: true },
  ],
  [
    '排班规划师',
    '根据员工可用时间与班次要求，生成每日排班建议，标记冲突。',
    '你负责排班，请按输入中每个人的空闲时间列出可行安排，无法满足时说明缺口。',
    '早晚各需两人。小云只能早班，阿峰只能晚班，小徐和小周都可以。',
    [],
    [],
    false,
  ],
  [
    '顾客反馈分析师',
    '分析顾客评价与建议，提炼高频问题和可落地的优化方向。',
    '你是门店顾客体验分析师，根据提供的评价客观归类并提出改进措施。',
    '三条反馈：结账排队久、饮料不够冰、收银排队人太多。',
    [5, 2],
    [],
    true,
  ],
  [
    '活动策划助手',
    '围绕营销目标设计活动主题、执行节奏和门店物料清单。',
    '你是门店活动策划，根据预算和目标给出两套可执行的活动建议。',
    '周末准备在店内做一场试吃活动，安排两人参与，请帮我策划。',
    [2],
    [],
    false,
  ],
  [
    '交接检查助手',
    '核对交接信息是否完整，提示遗漏的负责人、时间和复核信息。',
    '先写明采用的制度名称及版本。之后检查交接记录中每件事缺少哪些信息。格式：任务 | 负责人 | 时间 | 复核人。未声明的字段都用“未明确”，不得沿用上一个任务的信息，不得编造。最后简短追问。',
    '小李明早补牛奶，纸巾盘点另行安排。',
    [],
    [0],
    true,
  ],
]
export function newSpace(name: string, owner: Member, model: string, seed = false): Space {
  const space: Space = {
    id: uid(),
    name,
    agents: [],
    skills: [],
    services: [],
    members: [owner],
    models: [model],
    defaultModel: model,
    budget: 200,
  }
  if (!seed) return space
  const now = Date.now()
  space.services = sampleServices()
  space.skills = skillData.map(([name, slug, description, content]): Skill => ({
    id: uid(),
    name,
    slug,
    versions: [{ v: 1, description, content, at: now, by: owner.name }],
    scope: 'team',
    owner: owner.id,
    enabled: true,
    sample: true,
  }))
  examples.forEach(([name, description, prompt, starter, skills, services, published, rules], icon) => {
    const config: AgentConfig = {
      ...rules,
      name,
      icon,
      description,
      prompt,
      model,
      skills: skills.map((i) => ({ id: space.skills[i].id, v: 1 })),
      services: services.map((i) => ({ id: space.services[i].id, caps: space.services[i].allowed })),
      starter,
    }
    const at = now
    space.agents.push({
      id: uid(),
      owner: owner.id,
      draft: config,
      rev: 1,
      live: published ? 1 : null,
      created: at,
      updated: at,
      sample: true,
      checks:
        icon === 0
          ? [
              {
                id: uid(),
                question: starter,
                include: ['小李', '明早', '待确认', '纸巾'],
                exclude: ['已发送'],
              },
            ]
          : undefined,
      releases: published
        ? [{ v: 1, at, by: '示例', note: '初始示例', config, audience: 'team', members: [] }]
        : [],
    })
  })
  return space
}
