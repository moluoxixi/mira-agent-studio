import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyConfig } from './types.ts'
import type { Service, McpServer } from '@mira/contracts/mcp'
import { selectedMcp, serverCatalog, bindingState, setChoice, selectedFor } from './mcp-bindings.ts'

test('相同来源工具只能绑定一次，不同 MCP 可分别绑定同一来源的不同工具，移除不牵连其他授权', () => {
  const source: Service = {
    id: 'goods',
    name: '示例',
    description: '',
    source: 'local',
    type: 'sample',
    enabled: true,
    at: 1,
    allowed: ['a', 'b'],
    capabilities: ['a', 'b'].map((id) => ({
      id,
      name: id,
      kind: 'tool',
      definition: 'def-' + id,
      desc: '',
      readOnly: true,
    })),
  }
  const service = (id: string): McpServer => ({
    id,
    name: id,
    v: 1,
    description: '',
    at: 1,
    enabled: true,
    accessRev: 0,
    tools: source.capabilities.map((c) => ({
      cap: c.id,
      service: source.id,
      definition: c.definition!,
      v: 1,
      name: c.name,
    })),
  })
  const team = { services: [source], mcpServers: [service('A'), service('B')] }
  const config = emptyConfig('llm')
  const [a, b, native] = serverCatalog(team)
  setChoice(config, a.tools[0], true)
  setChoice(config, b.tools[1], true)
  setChoice(config, b.tools[0], true)
  setChoice(config, native.tools[0], false)
  assert.equal(config.services.length, 1)
  assert.equal(bindingState(config, b.tools[0]), 'elsewhere')
  assert.equal(bindingState(config, native.tools[0]), 'elsewhere')
  assert.deepEqual(selectedFor(config, b), [{ source: source.id, id: 'b' }])
  assert.deepEqual(
    selectedMcp(team, config).map((g) => g.name),
    ['A', 'B'],
  )
  setChoice(config, b.tools[1], false)
  assert.deepEqual(config.services[0].caps, ['a'])
  team.mcpServers[0].enabled = false
  assert.match(selectedMcp(team, config)[0].items[0].issue, /停用/)
  source.capabilities[0].definition = 'updated'
  assert.equal(serverCatalog(team)[0].missing.length, 1)
  assert.match(selectedMcp(team, config)[0].items[0].issue, /失效/)
  setChoice(config, a.tools[0], false)
  assert.deepEqual(config.services, [])
})
