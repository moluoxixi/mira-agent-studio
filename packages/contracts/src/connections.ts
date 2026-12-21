export type EndpointKind =
  'responses' | 'chat' | 'mcp' | 'business' | 'ragflow' | 'knowledge-api' | 'a2a' | 'skill'
export type Connector = {
  id: string
  team: string
  kind: EndpointKind
  name: string
  url: string
  description: string
  enabled: boolean
  keySet: boolean
  target?: string
  sensitive?: boolean
  viaContextForge?: boolean
  model?: string
  context?: number
  method?: 'GET' | 'POST'
  datasets?: string[]
  allowIndexing?: boolean
  free?: boolean
  inputPrice?: number
  outputPrice?: number
  at: number
}
