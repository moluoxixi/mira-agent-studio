// App mounts Home at #home and InboxBadge inside its navigation button.
// #home/item/:id revalidates an opaque InboxItem.id before routing. This is
// also the entry for a reminder in the currently selected team.
// Resolve these ids against the destination's authorized list before opening
// its existing dialog. A hash is never an access grant.
// #tasks/review/:id, #tasks/item/:id, #reviews/:id, #catalog/review/:id
// #staff/:employee/:team/{case|plan}/:id, #staff//:team/delivery/:id
// #business/receipts/:id, #business/incident/:id, #business/impact
// #quality/{feedback|review}/:id
// #gateway/{grants|orders|versions}/:id
// Knowledge and Usage keep the routes returned by their own todo providers.
export const inboxCategories = {
  approval: '审批',
  input: '补件',
  delivery: '交付验收',
  failure: '异常处理',
  plan: '计划暂停',
  knowledge: '知识变更',
  access: '授权与到期',
  billing: '预算与告警',
  receipt: '回执核对',
  quality: '质量复核',
  task: '办理进度',
  handover: '交接表',
} as const
export const inboxStatuses = {
  todo: '待处理',
  overdue: '已超时',
  notice: '站内通知',
  progress: '办理中',
  done: '已办结',
} as const
export type InboxItem = {
  id: string
  category: keyof typeof inboxCategories
  status: keyof typeof inboxStatuses
  title: string
  action: string
  owner: string
  due?: number
  at?: number
  unread: boolean
}
export type InboxCount = { unread: number; pending: number; overdue: number }
export type InboxLink = { label: string; path: string; detail: string }
export type InboxBoard = InboxCount & {
  items: InboxItem[]
  roles: string[]
  links: InboxLink[]
  assistants: { id: string; name: string; icon: number; sample: boolean; approval: boolean }[]
  staff: { id: string; name: string; code: string; manager: boolean }[]
  guide: boolean
  unbound: boolean
  asOf: number
}
export type InboxDestination = InboxCount & { path: string }
export const handoverFields = { task: '事项', owner: '负责人', time: '时间', reviewer: '复核人' } as const
export type HandoverField = keyof typeof handoverFields
export type HandoverCells = Partial<Record<HandoverField, string>>
export type HandoverRow = {
  sheet: number
  line: number
  original: HandoverCells
  added: HandoverCells
}
export type Handover = {
  id: string
  rev: number
  at: number
  expires: number
  completed?: number
  sample: boolean
  name: string
  fields: HandoverField[]
  rows: HandoverRow[]
}
export const handoverSample = [
  ['事项', '负责人', '时间', '复核人'],
  ['补牛奶', '小林', '周二', '小周'],
  ['盘点纸巾', '待确认', '另行安排', '小周'],
]
export const missingCell = (value?: string) =>
  !value?.trim() ||
  /^(?:[?？—–-]+|待定|待补充?|待填写|待确认|未确认|未明确|未提供|未填写|另行安排|空缺|未知|无|N\/A)$/i.test(
    value.trim(),
  )
export function handoverGaps(item: Handover) {
  return item.rows.flatMap((row, index) =>
    item.fields.filter((field) => missingCell(row.original[field])).map((field) => ({ index, field })),
  )
}
export const isPending = (item: InboxItem) => item.status === 'todo' || item.status === 'overdue'
