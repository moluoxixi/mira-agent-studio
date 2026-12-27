export type ReceiptState = 'sending' | 'done' | 'blocked' | 'failed' | 'unknown'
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
