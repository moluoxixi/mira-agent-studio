export const noticeStates = {
  sending: '正在发送',
  done: '已送达',
  blocked: '已阻止',
  failed: '未送达',
  unknown: '待确认',
} as const
export type ReceiptState = keyof typeof noticeStates
export type NoticeBoard = {
  terminal?: boolean
  ready: boolean
  canBind: boolean
  host?: string
  teamEnabled: boolean
  optedIn: boolean
  until?: number
  stamp: string
  recent: { id: string; at: number; status: ReceiptState; attempts: number; canRetry: boolean }[]
}
