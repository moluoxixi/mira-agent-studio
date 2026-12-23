import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { request } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { origin, data, eventually } from './support.mjs'
export async function replica(t, s) {
  const cfg = join(data(t), 'gateway.json')
  writeFileSync(cfg, JSON.stringify(s.cfg), { mode: 0o600 })
  const other = await origin()
  const proc = spawn(process.execPath, ['services/gateway/src/main.ts'], {
    stdio: ['ignore', 'ignore', 'inherit'],
    env: { GATEWAY_CONFIG: cfg, MIRA_GATEWAY_PORT: new URL(other).port },
  })
  const stopped = once(proc, 'exit')
  t.after(async () => {
    if (proc.exitCode === null) proc.kill()
    await stopped
  })
  function send(path, body, headers = {}) {
    return new Promise((resolve, reject) => {
      const req = request(
        other + path,
        {
          method: body ? 'POST' : 'GET',
          headers: { ...headers, Host: new URL(s.g).host, 'content-type': 'application/json' },
        },
        (res) => {
          let text = ''
          res.setEncoding('utf8')
          res.on('data', (part) => (text += part))
          res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }))
        },
      )
      req.on('error', reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  }
  await eventually(async () => {
    assert.equal(proc.exitCode, null)
    return await send('/.well-known/oauth-protected-resource/mcp').then(
      (r) => r.status === 200,
      () => false,
    )
  })
  return async (p, name, args, headers) => {
    const r = await send(
      '/mcp',
      { id: 99, jsonrpc: '2.0', method: 'tools/call', params: { name, arguments: args } },
      { ...p.auth, ...headers },
    )
    return r.body
  }
}
