export const exportKinds = {
  answer: '回答',
  attachment: '上传附件',
  artifact: '生成文稿',
} as const
export type ExportKind = keyof typeof exportKinds
export type ExportRule = {
  id: string
  person: string
  agent: string
  kinds: ExportKind[]
  until: number
  reason: string
  at: number
  by: string
  invalid?: boolean
}
export type ExportPolicyView = {
  revision: number
  roster: string
  readOnly: boolean
  rules: ExportRule[]
}
