export type GrantKey = { id: string; version: number; target: string; purpose: string; agentId: string }
export type Grant = GrantKey & { revision: number; state: string; expiresMs: number }
export type Connection = {
  id: string
  version: number
  revision: number
  state: string
  kind: string
  createdMs: number
}
export type ConnectionCatalog = {
  items: Connection[]
  grants: Grant[]
  targets: { ref: string; kind: string }[]
}
export const purposes: Record<string, string> = {
  a2a: '助手协作',
  probe: '模型试连',
  knowledge: '知识检索',
  trial: '助手试用',
  chat: '对话',
  quality: '质量检查',
  edit: '辅助编辑',
  creation: '辅助创建',
}
export function matchingGrant(grants: Grant[], key: GrantKey) {
  return grants.find(
    (g) =>
      g.id === key.id &&
      g.version === key.version &&
      g.agentId === key.agentId &&
      g.target === key.target &&
      g.purpose === key.purpose,
  )
}
