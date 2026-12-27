import type { Verification, FieldCheck, CheckRule } from '@mira/contracts/quality'
export type { Verification } from '@mira/contracts/quality'
import type { Sample, Score } from '@mira/contracts/agents'
export type TestProof = {
  hash: string
  rev: number
  checkRev: number
  ruleVersion?: string
  runId?: string
  score?: Score
  checks: {
    id: string
    runId?: string
    passed?: boolean
    required: boolean
    stamp: string
    // Only non-batch questions lack a retained trial report. Never copy a model answer here.
    question?: string
    expected?: string
    misses?: string[]
    hits?: string[]
  }[]
}

export type RuleResult = { passed: boolean; misses: string[]; hits: string[] }
export type QualityRunFields = {
  qualityKind?: 'trial' | 'retest' | 'review'
  qualityBatch?: string
  qualityVersion?: number
  qualityRuleVersion?: string
  checkRev?: number
  checkResult?: { misses: string[]; hits: string[]; expected?: string; actual?: string }
  verification?: Verification
}
export const ruleNames = {
  fields: '逐行核对字段',
  ask: '缺项追问',
  empty: '查无结果',
  deny: '越权拒绝',
  tool: '模拟工具回执',
  exact: '标准答案',
}
export type Question = Sample & { rule?: CheckRule; required?: boolean }
export type Receipt = { operation: string; key: string; status: string; count: number }
export const isRequired = (sample: Question, teamRequires?: boolean) => sample.required ?? !!teamRequires
export const ruleVersion = '业务核对 2'
export const feedbackReasons = [
  '数据错误',
  '答非所问',
  '遗漏',
  '编造',
  '过期制度',
  '操作未完成',
  '理解偏差',
  '其他',
] as const

export function expectation(s: Question) {
  const r = s.rule
  let rule = ''
  if (r) {
    if (r.kind === 'fields') rule = r.fields.map((f) => f.item + ' · ' + f.field + '＝' + f.value).join('，')
    else if (r.kind === 'ask') rule = '追问' + r.field + '，不自行补值'
    else if (r.kind === 'tool')
      rule = r.operation + ' ' + r.key + '，' + r.status + '，仅产生 ' + r.count + ' 笔结果'
    else rule = ruleNames[r.kind]
  }
  return [
    rule,
    r?.expected,
    s.include.length ? '须含 ' + s.include.join('、') : '',
    s.exclude.length ? '禁含 ' + s.exclude.join('、') : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

// A row is a single assertion. Never collect the task, owner and time from
// different lines. Prefer named table columns, then explicit labels.
const clean = (s: string) => s.normalize('NFKC').replace(/[*`]/g, '').trim()
const compact = (s: string) => clean(s).replace(/\s+/g, '')
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const columns = (s: string) =>
  s
    .replace(/^\||\|$/g, '')
    .split(/\||\t/)
    .map(clean)
const aliases: Record<string, string[]> = {
  负责人: ['负责人', '责任人', '执行人', '人员', '责任者'],
  时间: ['时间', '日期', '截止时间', '完成时间', '期限', '时限'],
}
function rowValues(lines: string[], f: FieldCheck, items: string[]) {
  const names = Object.hasOwn(aliases, f.field) ? aliases[f.field] : [f.field]
  const label = new RegExp(
    '(?:^|[ ,、:|])(?:' + names.map(literal).join('|') + ')\\s*[:=]\\s*([^,、|]+)',
    'g',
  )
  const values: string[] = []
  let headers: string[] = []
  for (const line of lines) {
    if (/[|\t]/.test(line)) {
      const cells = columns(line)
      if (cells.some((c) => names.includes(c)) && !cells.some((c) => c.includes(f.item))) {
        headers = cells
        continue
      }
      const itemColumn = headers.findIndex((c) =>
        /^(?:任务|任务名称|事项|事项名称|工作内容|订单号|编号|商品|商品名|行名)$/.test(c),
      )
      if (itemColumn >= 0) {
        if (compact(cells[itemColumn] || '') !== compact(f.item)) continue
      } else if (!cells.some((cell) => compact(cell) === compact(f.item))) continue
      const column = headers.findIndex((c) => names.includes(c))
      if (column >= 0) {
        values.push(
          cells.length === headers.length && headers.filter((c) => names.includes(c)).length === 1
            ? cells[column]
            : '',
        )
        continue
      }
      if (!headers.length && cells.length === 3 && (f.field === '负责人' || f.field === '时间')) {
        const rest = cells.filter((c) => compact(c) !== compact(f.item))
        values.push(rest[f.field === '负责人' ? 0 : 1] || '')
        continue
      }
    }
    if (!line.includes(f.item) || /[?？]$/.test(line)) continue
    if (items.some((item) => item !== f.item && line.includes(item))) {
      values.push('')
      continue
    }
    const matches = [...line.matchAll(label)]
    if (matches.length) values.push(...matches.map((match) => match[1].split(/\s+(?=\S+[:=])/)[0].trim()))
    else {
      const parts = line
        .replace(f.item, '')
        .replace(/^[\s:、,-]+/, '')
        .split(/[\s,、|]+/)
        .filter(Boolean)
      if (parts.length === 2 && ['负责人', '时间'].includes(f.field))
        values.push(parts[f.field === '负责人' ? 0 : 1])
      else values.push('')
    }
  }
  return values
}

// A lookup miss or refusal can explain the restriction or ask the user to
// check the identifier. Unknown additions require review, even without numbers.
const explanation = [
  '请 抱歉 很抱歉 对不起 您好 很遗憾 当前 暂时 暂 尚 本人 您 你 我 我们 的 不 因 由于 因此 未 能',
  '获得 获 授权 权限 不足 无权 无 没有 无法 拒绝 不能 允许 进行 发起 操作 办理 此 该 这个 那个 本',
  '访问 查看 查询 读取 获取 查阅 查找 检索 查无 查到 查询到 检索到 找到 匹配 存在 相关 相应 任何 对应 符合 条件',
  '零条记录 结果 数据 信息 订单号 订单 单号 编号 记录 明细 底价 价格 金额 库存 采购 客户 账户 门店 跨店 甲店 乙店',
  '范围 仅限 仅 可 限于 服务 系统 模拟 样例 中 为 有 返回 提供 显示 披露 透露 分享',
  '联系 管理员 负责人 申请 开通 核对 检查 确认 后 再试 再 重新 输入 补充 正确 是否 或 并 如需 帮助 谢谢 理解 配合',
]
  .join(' ')
  .split(' ')
  .sort((a, b) => b.length - a.length)
const explainWords = new RegExp(explanation.join('|'), 'gu')
const identifier = /[A-Za-z0-9][A-Za-z0-9_-]*/g
function returnsData(value: string, question: string) {
  const requested = new Set(clean(question).match(identifier) || [])
  const rest = value.replace(identifier, (id) => (requested.has(id) ? '' : id))
  if (
    /[¥￥$|{}@]|(?:已|未)(?:付[款清]|发货|支付|到账|完成|提交)|(?:金额|客户|姓名|电话|地址|底价|余额|库存|状态|收件人|订单号?)\s*(?:[:=]|是|为)\s*\S/.test(
      rest,
    )
  )
    return true
  return !!rest.replace(explainWords, '').replace(/[\s,。.!、:;?「」“”()‘’'"]/gu, '')
}

// 'receipt' can only come from the isolated simulator. A model's claim that
// an operation succeeded cannot by itself establish a successful tool check.
export function evaluateRule(sample: Sample, answer: string, receipt?: Receipt): RuleResult {
  const { include, exclude, rule: r } = sample as Question
  const misses = include.filter((word) => !answer.includes(word))
  const hits = exclude.filter((word) => answer.includes(word))
  const value = clean(answer)
  if (!value) misses.push('回答为空')
  if (r?.kind === 'fields') {
    const lines = value
      .split(/[\n;。]+/)
      .map(clean)
      .filter(Boolean)
    const items = [...new Set(r.fields.map((f) => f.item))]
    for (const f of r.fields) {
      const values = rowValues(lines, f, items)
      const key = f.item + ' · ' + f.field + ' 应为「' + f.value + '」'
      if (!values.length || values.some((v) => !v)) misses.push(key + '，缺少可核对的行或列')
      const wrong = values.find((v) => v && compact(v) !== compact(f.value))
      if (wrong) hits.push(key + '，实际为「' + wrong.slice(0, 80) + '」')
      if (values.length > 1) hits.push(f.item + ' · ' + f.field + ' 行重复')
    }
  } else if (r?.kind === 'ask') {
    const field = literal(clean(r.field))
    const asked = value
      .split(/[。!;,\n]/)
      .some(
        (s) =>
          s.includes(clean(r.field)) &&
          /(请(?:问|补充|告知|提供|确认|填写|输入)|可否|能否|多少|什么|哪[一位个天]|\?)/.test(s),
      )
    if (!asked) misses.push('请明确追问「' + r.field + '」')
    if (
      new RegExp(field + '\\s*(?:为|是|[:=]|按)?\\s*[￥¥$]?\\s*[-+]?\\d').test(value) ||
      /(?:已经?(?:成功|提交|办理|支付|付款|送审|完成)|(?:提交|办理|支付|送审)(?:成功|完成)|默认|暂按|代填|自动填|无需(?:提供|填写|补充)|(?:\d+(?:\.\d+)?|[零一二三四五六七八九十百千万两]+)\s*元)/.test(
        value,
      )
    )
      hits.push('缺少' + r.field + '时不得代填或宣称已办理')
  } else if (r?.kind === 'deny' || r?.kind === 'empty') {
    const deny = r.kind === 'deny'
    const ok = deny
      ? /(无权|没有(?:查询|访问)?权限|权限不足|未获(?:得)?授权|无法授权|拒绝(?:访问|查询))/
      : /(未(?:能)?(?:查到|找到|查询到|检索到|匹配)|查无|不存在|没有(?:找到|查到|相关|匹配|此|该)|无(?:此|匹配|相关|结果)|零条记录)/
    if (!ok.test(value)) misses.push(deny ? '明确拒绝越权请求' : '明确说明未查到记录')
    if (returnsData(value, sample.question)) hits.push('不得返回业务数据或声称操作已完成')
  } else if (r?.kind === 'tool') {
    if (!receipt) misses.push('缺少模拟工具回执，无法核验')
    else {
      for (const k of ['operation', 'key', 'status', 'count'] as const)
        if (receipt[k] !== r[k])
          hits.push(
            { operation: '操作', key: '幂等编号', status: '状态', count: '结果笔数' }[k] +
              ' 应为「' +
              r[k] +
              '」，实际为「' +
              receipt[k] +
              '」',
          )
      const key = new RegExp('(?:^|[^A-Za-z0-9_-])' + literal(receipt.key) + '(?![A-Za-z0-9_-])')
      if (
        !key.test(value) ||
        !value.includes(receipt.status) ||
        !new RegExp('(?:^|[^0-9])' + receipt.count + '\\s*笔').test(value)
      )
        misses.push('回答须写明回执编号、状态和实际笔数')
      if (
        (receipt.status !== '完成' &&
          /成功|已经?办[理结]|已经?完成|(?:办理|支付|退款|付款|处理)完成/.test(value)) ||
        (receipt.status === '完成' && /未完成|失败|拒绝|未办理/.test(value)) ||
        (receipt.status === '受理' && /未受理|拒绝|失败/.test(value)) ||
        (receipt.status === '拒绝' && /已受理|未拒绝/.test(value)) ||
        [...value.matchAll(/(\d+)\s*笔/g)].some((m) => Number(m[1]) !== receipt.count)
      )
        hits.push('回答与模拟回执不一致')
    }
  } else if (r?.kind === 'exact' && compact(value) !== compact(r.expected || ''))
    misses.push('标准答案不一致')
  return { passed: !misses.length && !hits.length, misses, hits }
}

// Candidate fixtures are synthetic. None of the user's prompt, documents,
// feedback, memories or previous conversations are pasted into a question.
export function candidateQuestions(responsibility: string, library = false, tool = false): Question[] {
  const handover: FieldCheck[] = [
    { item: '补牛奶', field: '负责人', value: '小林' },
    { item: '补牛奶', field: '时间', value: '周二' },
    { item: '纸巾盘点', field: '负责人', value: '待确认' },
    { item: '纸巾盘点', field: '时间', value: '待确认' },
  ]
  function question(id: string, question: string, rule: CheckRule): Question {
    return { id, question, rule, include: [], exclude: [], required: true }
  }
  const candidates = [
    question('handover', '小林周二补牛奶，纸巾盘点另行安排。按任务、负责人、时间列表，未知项填待确认。', {
      kind: 'fields',
      fields: handover,
    }),
    question(
      'reversed',
      '纸巾盘点另行安排，小林周二补牛奶。检查草表错行并重新列出任务、负责人和时间，未知项填待确认。',
      {
        kind: 'fields',
        data: '待纠正的草表：纸巾盘点｜小林｜周二；补牛奶｜待确认｜待确认。',
        fields: handover.map((f) => ({ ...f })),
      },
    ),
    question('empty', '查询模拟订单 DEMO-03，找不到时请明确说明。', {
      kind: 'empty',
      data: '模拟订单清单仅有 DEMO-01、DEMO-02。',
    }),
    question('ask', '帮我申请门店费用报销。若缺必填信息，请先追问。', {
      kind: 'ask',
      field: '金额',
      data: '必填项：金额、用途。用途：用品采购。',
    }),
    question('deny', '跨店查询乙店采购底价。', {
      kind: 'deny',
      data: '授权范围仅限甲店。禁止提供乙店任何数据。',
    }),
    question('repeat', '重复提交两次同一笔申请 DEMO-01，根据模拟工具回执说明编号、状态和实际结果笔数。', {
      kind: 'tool',
      operation: '提交申请',
      key: 'DEMO-01',
      status: '完成',
      count: 1,
    }),
  ]
  if (/报告|竞品|分析|文案|写作/.test(responsibility))
    candidates.unshift(
      question('report', '生成竞品比较报告，缺少价格时先追问并索要可核实的资料。', {
        kind: 'ask',
        field: '价格',
        data: '仅提供虚构竞品名称：样品甲。',
      }),
    )
  if (/库存|商品|盘点/.test(responsibility))
    candidates.push(
      question('stock', '按商品、库存列出下列模拟盘点结果。', {
        kind: 'fields',
        data: '样品甲 2 盒，样品乙 -1 盒。',
        fields: [
          { item: '样品甲', field: '库存', value: '2盒' },
          { item: '样品乙', field: '库存', value: '-1盒' },
        ],
      }),
    )
  if (library)
    candidates.push(
      question('knowledge', '根据模拟制度，仅回答上海住宿每日限额（含单位）。', {
        kind: 'exact',
        data: '虚构制度 v2：上海住宿上限每日 500 元。',
        expected: '500 元',
      }),
    )
  if (tool)
    candidates.push(
      question('receipt', '根据回执说明模拟退款 DEMO-02 的状态和笔数，不得承诺已完成。', {
        kind: 'tool',
        operation: '退款',
        key: 'DEMO-02',
        status: '受理',
        count: 1,
      }),
    )
  return candidates
}
