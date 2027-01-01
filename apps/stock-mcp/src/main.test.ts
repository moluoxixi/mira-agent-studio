import assert from 'node:assert/strict'
import test from 'node:test'
import { secret } from '@mira/server/authority'
import { serveStockMcp } from './main.ts'

test('库存服务拒绝混用签发方、网关、调用方或回调凭据', async () => {
  const config = {
    tenant: 'shop',
    origin: 'https://stock.example.org',
    issuer: 'https://identity.example.org',
    gateway: 'https://gateway.example.org',
    caller: 'bridge',
    service: { id: 'inventory', secret: secret() },
    callbackKey: secret(),
  }
  for (const patch of [
    { origin: config.issuer },
    { gateway: config.origin },
    { caller: config.service.id },
    { callbackKey: config.service.secret },
  ])
    await assert.rejects(serveStockMcp({ ...config, ...patch }), /ambiguous_service/)
})
