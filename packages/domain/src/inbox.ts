// Resolve opaque item IDs against the current authorized list before opening a destination.
export type InboxItem = {
  id: string
  category:
    | 'approval'
    | 'input'
    | 'delivery'
    | 'failure'
    | 'plan'
    | 'knowledge'
    | 'access'
    | 'billing'
    | 'receipt'
    | 'quality'
    | 'task'
    | 'handover'
  status: 'todo' | 'overdue' | 'notice' | 'progress' | 'done'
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
export type HandoverField = 'task' | 'owner' | 'time' | 'reviewer'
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
