export type Verification = { status: 'verified' | 'wrong' | 'unknown'; at: number; details: string[] }
export type FieldCheck = { item: string; field: string; value: string }
export type CheckRule = { data?: string; expected?: string } & (
  | { kind: 'fields'; fields: FieldCheck[] }
  | { kind: 'ask'; field: string }
  | { kind: 'empty' | 'deny' | 'exact' }
  | { kind: 'tool'; operation: string; key: string; status: '完成' | '受理' | '拒绝'; count: number }
)
