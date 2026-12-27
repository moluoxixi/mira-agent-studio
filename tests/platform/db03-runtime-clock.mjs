// Advance only this executor's interval while its generation is outstanding.
import { mock } from 'node:test'

const wall = Date.now
const request = globalThis.fetch
let elapsed = 0
mock.timers.enable({ apis: ['setInterval'] })
mock.method(Date, 'now', () => wall() + elapsed)
function pulse() {
  elapsed += 25000
  mock.timers.tick(25000)
}

process.once('message', pulse)
mock.method(globalThis, 'fetch', async (url, options) => {
  const response = await request(url, options)
  if (!response.ok || !url.endsWith('/renew')) return response
  // Convert both real lease deadlines from the isolated database's shifted time base.
  const lease = await response.json()
  lease.jobExpiresAt += elapsed
  lease.instanceExpiresAt += elapsed
  setImmediate(elapsed < 1125000 ? pulse : () => process.send('renewed'))
  return Response.json(lease, response)
})
