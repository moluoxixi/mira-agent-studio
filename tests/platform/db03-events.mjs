import { createHash, createHmac, randomUUID } from 'node:crypto'

export async function delivery(f, path, event, options = {}) {
  const space = !path.endsWith('/enterprise/events')
  const tenant = options.tenant ?? 'north'
  const issued = String(Date.now())
  const nonce = randomUUID()
  const method = event == null ? 'GET' : 'POST'
  const raw = event == null ? '' : JSON.stringify(event)
  const domain = options.domain ?? (space ? 'space' : 'identity')
  const key = options.key ?? f.env[space ? 'SPACE_KEY' : 'EVENT_KEY']
  const channel = f.config?.tenants.find((company) => company.tenant === tenant)?.spaceEvents
  const target =
    domain === 'space' ? [options.audience ?? channel?.audience, options.epoch ?? channel?.epoch] : []
  const proof = [
    domain,
    tenant,
    ...target,
    issued,
    nonce,
    method,
    path,
    createHash('sha256').update(raw).digest('hex'),
  ].join('\n')
  const headers = {
    'Content-Type': 'application/json',
    'X-Mira-Tenant': tenant,
    'X-Mira-Time': issued,
    'X-Mira-Nonce': nonce,
    'X-Mira-Signature': createHmac('sha256', key).update(proof).digest('hex'),
  }
  const response = await fetch(f.base + path, { method, headers, body: event == null ? undefined : raw })
  return { status: response.status, body: await response.json() }
}
