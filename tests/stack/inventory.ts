import { createServer } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { type Lab, close, listen } from './engine.ts'

// Isolated sample business system. The ACL lives at the data source, after token verification.
export async function inventory(
  lab: Lab,
  verify: (token: string) => Promise<string>,
  acl: Map<string, string>,
  delegations?: Map<string, { subject: string; until: number }>,
) {
  const calls: { subject: string; code: string; allowed: boolean }[] = []
  const service = createServer(async (req, res) => {
    if (req.url !== '/mcp' || req.method !== 'POST') {
      res.writeHead(405)
      res.end()
      return
    }
    let subject: string
    try {
      subject = await verify(req.headers.authorization?.replace(/^Bearer /, '') || '')
    } catch {
      res.writeHead(401)
      res.end()
      return
    }
    try {
      const backend = new Server({ name: 'inventory', version: '1.0.0' }, { capabilities: { tools: {} } })
      backend.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: [
          {
            name: 'lookup_stock',
            description: '按商品编码查询当前账号所在门店的库存',
            inputSchema: {
              type: 'object',
              properties: { code: { type: 'string' } },
              required: ['code'],
              additionalProperties: false,
            },
            annotations: { readOnlyHint: true },
          },
        ],
      }))
      backend.setRequestHandler(CallToolRequestSchema, ({ params }) => {
        const reference = String(req.headers['x-mira-delegation'] || '')
        if (reference) {
          const record = delegations?.get(reference)
          if (!record || record.until <= Date.now() || record.subject !== subject)
            return { isError: true, content: [{ type: 'text', text: '未确认委托' }] }
          delegations?.delete(reference)
        }
        const code = String(params.arguments?.code)
        const allowed = acl.has(subject) && params.name === 'lookup_stock' && code === 'C58'
        calls.push({ subject, code, allowed })
        return allowed
          ? { content: [{ type: 'text', text: '商品 C58 的库存为 ' + acl.get(subject) + ' 瓶。' }] }
          : {
              isError: true,
              structuredContent: { code: 'BUSINESS_DENIED' },
              content: [{ type: 'text', text: '未获该门店的查询权限' }],
            }
      })
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      })
      await backend.connect(transport)
      res.on('close', () => {
        void backend.close()
      })
      await transport.handleRequest(req, res)
    } catch {
      if (!res.headersSent) res.writeHead(503)
      res.end()
    }
  })
  const url = (await listen(service)) + '/mcp'
  lab.after(() => close(service))
  return { url, calls }
}
