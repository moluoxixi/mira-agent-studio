export type McpAccessStatus = 'pending' | 'approved' | 'rejected' | 'revoked' | 'expired' | 'stale'
export type McpClientView = {
  id: string
  name: string
  identity: string
  recipient: string
  purpose: string
  tools: string[]
}
export type McpAccessView = {
  id: string
  application: string
  identity: string
  recipient: string
  purpose: string
  version: number
  tools: string[]
  reason: string
  expires: number
  limit: number
  used: number
  at: number
  requester: string
  reviewer?: string
  status: McpAccessStatus
  canReview: boolean
  canRevoke: boolean
}
export type McpAccessPage = {
  enabled: boolean
  version: number
  address?: string
  issue?: string
  clients: McpClientView[]
  grants: McpAccessView[]
  canRequest: boolean
}
