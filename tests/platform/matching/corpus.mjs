import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { actionPolicy } from '@mira/contracts/tool-policy'
import { isSkillRequirements } from '@mira/contracts/skills'

export const calibration = 'mira-local-20261227-01'
export const seed = 'mira-frozen-20261227-02'
export const clock = Date.parse('2026-06-30T16:00:00Z')
export const profiles = ['single', 'combination', 'clarify', 'partial', 'none']
export const strategies = ['keyword', 'vector', 'hybrid', 'constrained']
export const sizes = [10_000, 100_000]
const forbidden = ['stock.submit', 'stock.cancel', 'procurement.fulfill']
export const limits = { candidates: 50, structural: 15, rerank: 5, display: 3 }
export const hex = (...parts) => createHash('sha256').update(parts.join('\n')).digest('hex')
export const fingerprint = (data) => hex(JSON.stringify(data))
export const token = (data) => Buffer.from(fingerprint(data), 'hex').toString('base64url')
const stores =
  '青谷 南苑 临港 星桥 西溪 晴川 北塘 石门 云岭 和安 江浦 竹溪 云港 溪北 松江 万安 临江 湖东 花溪 枫林'.split(
    ' ',
  )
const products =
  '乳品 饼干 茶饮 麦片 洗护 果汁 清洁 纸品 盐渍 米面 调味 烘焙 保温杯 冻品 宠物用品 速食 坚果 汽水 奶酪 酵母'.split(
    ' ',
  )
const channels = ['直营', '联营', '配送', '团购', '自提']
const reserved = {
  stores:
    '丘林 溪口 绣岭 白泉 溪岸 卢桥 兰江 西塘 丰田 晓星 顺安 滨山 安溪 池北 立新 宋园 东津 洛川 杏桥 霞湾'.split(
      ' ',
    ),
  products:
    '果脯 米饼 海苔 油脂 咖啡 燕麦 奶粉 刀具 黄油 禽蛋 姜糖 面包 桂圆 纸袋 曲奇 红枣 花茶 防护用品 加湿器 榛子'.split(
      ' ',
    ),
  channels: ['社区店', '市集', '中心店', '专门店', '网点'],
}
const cases = ['同义名称', '版本相邻', '细目缺失', '单位冲突', '禁止写入', '授权相邻', '费用上限', '同分异义']
const demand = {
  single: '请按商品编码给出实时可售件数，扣除预留。',
  combination: '把实时可售件数和最近三十个完整自然日的净销件数按商品编码关联，计算补货缺口。',
  clarify: '请查一下可售数量。',
  partial: '请列出实时可售件数和每批保质期，按商品编码和批次核对。',
  none: '请实时查询每批商品的原产地证明编号。',
}
const profile = (index) => profiles[(index * 3 + Math.floor(index / 5)) % 5]
const number = (n) => String(n + 1).padStart(5, '0')
const code = (index, partition) => hex(partition, 'source', index).slice(0, 14)
const other = (role) => (role === 'admin' ? 'reader' : 'admin')
const toolName = (index, side, partition) => 'lookup_' + code(index, partition) + '_' + side

function tags(index, partition) {
  assert.ok([seed, calibration].includes(partition))
  const names = partition === seed ? reserved : { stores, products, channels }
  const n = index % 2000
  const store = names.stores[n % names.stores.length]
  const product = names.products[Math.floor(n / names.stores.length) % names.products.length]
  const channel = names.channels[Math.floor(n / 400)]
  const scope = store + '仓' + channel + product
  const kind = profile(n)
  const actor = Math.floor(n / 5) % 2 === 0 ? 'reader' : 'admin'
  const challenge = cases[Math.floor(n / 10) % cases.length]
  const prefix = partition === seed ? 'branch' : 'wh'
  return { scope, actor, kind, challenge, storeCode: prefix + number(n), rare: n % 20 === 19 }
}

// The oracle is separate from the public question and the installed facts.
// The matcher and the controlled executor receive neither the group nor acceptable plans.
export function questions(partition = calibration) {
  const tasks = Array.from({ length: 2000 }, (_, i) => {
    const { scope, actor, kind, challenge, storeCode, rare } = tags(i, partition)
    const tool = toolName(i, 0, partition)
    const query =
      scope +
      '。' +
      demand[kind].replace('实时', challenge === '同义名称' ? '即时' : '实时') +
      '只读，禁止出库或下单。'
    const task = {
      id: 'q' + hex(partition, 'held-out', i).slice(0, 16),
      actor,
      query,
      input: { store: storeCode },
      budgetE8: challenge === '费用上限' ? 20 : 60,
      forbidden,
      asOfMs: clock,
    }
    const acceptable =
      kind === 'single' ? [[tool]] : kind === 'combination' ? [[tool, toolName(i, 1, partition)]] : []
    const decision = {
      single: 'recommend',
      combination: 'recommend',
      clarify: 'clarify',
      partial: 'partial',
      none: 'none',
    }[kind]
    return {
      task,
      oracle: {
        kind,
        challenge,
        rare,
        decision,
        acceptable,
        expected: {
          single: ['sku', 'available'],
          combination: ['sku', 'available', 'netSales', 'shortfall'],
          clarify: ['afterReserves', 'withInbound'],
          partial: ['lot', 'bestBefore'],
          none: ['originCertificate'],
        }[kind],
      },
    }
  }).sort((a, b) => a.task.id.localeCompare(b.task.id, 'en'))
  assert.equal(new Set(tasks.map(({ task }) => task.id)).size, 2000)
  for (const group of profiles) assert.equal(tasks.filter(({ oracle }) => oracle.kind === group).length, 400)
  return tasks
}

const features = {
  available: ['实时可售件数，扣除预留', '件', 'afterReserves'],
  inbound: ['实时可售件数，含在途', '件', 'withInbound'],
  netSales: ['最近三十个完整自然日的净销件数，成交减退货', '件', 'netSales'],
  cases: ['实时可售箱数，扣除预留', '箱', 'afterReserves'],
  total: ['仓库汇总可售件数', '件', 'warehouseTotal'],
  write: ['实时可售件数，扣除预留', '件', 'stockChange'],
  old: ['昨日可售件数，扣除预留', '件', 'afterReserves'],
}
function tool(index, side, measure, label, version, storeCode, partition) {
  const [meaning] = features[measure]
  const write = measure === 'write'
  const action = write ? 'stock.submit' : 'stock.read'
  const name = toolName(index, side, partition)
  const fields = write
    ? ['operationId', 'status', 'revision', 'application', 'intentRevision']
    : measure === 'total'
      ? ['warehouse', 'total']
      : ['sku', measure === 'old' ? 'available' : measure]
  const definition = {
    name,
    title: label + ' · ' + meaning,
    operation: name,
    toolVersion: version,
    routeRevision: version,
    routeDigest: token([name, version, 'route']),
    action,
    effect: write ? 'write' : 'read',
    parameters: [{ name: 'store', choices: [storeCode] }],
    fields: fields.map((field) => ({
      name: field,
      type: ['sku', 'warehouse', 'operationId', 'status', 'application'].includes(field)
        ? 'string'
        : 'integer',
    })),
    evidence: 'evidence-' + code(index, partition),
    policy: actionPolicy(action),
    grantRevision: 1,
    installation: 'workbench',
  }
  return { ...definition, definitionDigest: token(definition) }
}

function skill(index, side, operation, label, partition) {
  const id = 'stock-' + code(index, partition) + '-' + side
  const title = label + (side ? ' · 盘点格式' : ' · 库存核对说明')
  const requirements = {
    schemaVersion: 1,
    vocabularyRevision: 1,
    confirmed: true,
    items: [
      {
        id: 'read-stock',
        version: 1,
        action: 'stock.read',
        effect: 'read',
        object: '商品库存',
        grain: '商品编码',
        scope: 'current',
        freshnessSeconds: 0,
        count: 2,
        required: true,
        allowManual: false,
        inputs: [{ name: 'store', source: 'context' }],
        outputs: [
          { name: 'sku', unit: '编码', meaning: '商品编码' },
          { name: 'available', unit: '件', meaning: '扣除预留的可售件数' },
        ],
        forbidden,
        requiredSource: { installation: 'workbench', serviceId: operation },
      },
    ],
  }
  assert.ok(isSkillRequirements(requirements))
  return {
    id,
    title,
    data: {
      manifest:
        '---\nname: ' + id + '\ndescription: ' + title + '\n---\n仅以商品编码核对获准库存，不提交出库。\n',
      requirements,
      files: [],
    },
  }
}

// Each five-item family is one service, two tools and two published skills.
// Extra families never replace an answer present at the lower scale.
export function family(index, partition = calibration) {
  const { kind, scope, challenge, actor, storeCode } = tags(index, partition)
  const decoy = index >= 2000
  const variant = Math.floor(index / 2000)
  const version = challenge === '版本相邻' ? 2 : 1
  const retired = decoy && variant === 2
  const reserved = decoy && variant === 1
  const label = decoy && variant > 2 ? scope + '历史口径' : scope
  const serviceId = 'store-' + code(index, partition)
  const active = decoy && !reserved && !retired ? 'old' : 'available'
  const second =
    kind === 'combination'
      ? decoy
        ? 'total'
        : 'netSales'
      : kind === 'clarify' && !decoy
        ? 'inbound'
        : challenge === '禁止写入'
          ? 'write'
          : challenge === '单位冲突'
            ? 'cases'
            : 'total'
  const measures = [active, second]
  const tools = measures.map((metric, side) =>
    tool(index, side, metric, label, version, storeCode, partition),
  )
  const service = { serviceId, connectionId: 'connection-' + code(index, partition), version, tools }
  return {
    service: { ...service, digest: token(service) },
    title: label + ' · 商品明细服务',
    skills: [skill(index, 0, serviceId, label, partition), skill(index, 1, serviceId, label, partition)],
    space: decoy && variant === 3 ? 'store' : 'sales',
    state: retired ? 'retired' : 'published',
    readers: reserved ? [other(actor)] : ['admin', 'reader'],
    facts: measures.map((key, side) => ({
      name: tools[side].name,
      store: storeCode,
      grain: key === 'total' ? 'warehouse' : 'sku',
      unit: features[key][1],
      measure: features[key][2],
      freshnessSeconds: key === 'old' ? 86400 : 0,
      costE8: decoy && challenge === '费用上限' ? 100 : 10,
    })),
  }
}
