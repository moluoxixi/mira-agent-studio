import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { openTrial } from './trial.mjs'

const client = openTrial(JSON.parse(readFileSync(process.argv[2], 'utf8')))
const workspaceId = randomUUID()
const ticket = () => ({ workspaceId, runId: randomUUID(), instanceId: randomUUID() })
const marker = Buffer.from('local contract check ' + randomUUID())
const first = await client.create(ticket())
try {
  await client.save(first, workspaceId, 'probe', marker)
} finally {
  await client.terminate(first)
}
const second = await client.create(ticket())
try {
  assert.notEqual(first.sandboxID, second.sandboxID)
  assert.deepEqual(await client.read(second, workspaceId, 'probe'), marker)
  await assert.rejects(client.read(first, workspaceId, 'probe'), /VOLUME_READ_404/)
  console.log('本地接口模拟通过。已终止原实例，新实例读到同一卷的测试内容。')
} finally {
  await client.terminate(second)
}
