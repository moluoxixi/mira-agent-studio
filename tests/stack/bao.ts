import assert from 'node:assert/strict'
import { type Lab, live, secret } from './engine.ts'
export async function vault(lab: Lab, data: Record<string, string>) {
  const root = secret()
  const bao = await lab.service('openbao', {
    ports: [8200],
    mem: 256,
    env: {
      BAO_DEV_ROOT_TOKEN_ID: root,
      BAO_DEV_LISTEN_ADDRESS: '0.0.0.0:8200',
    },
  })
  await live(bao.url + '/v1/sys/health', 45000)
  const path = 'secret/data/mira/qa'
  async function post(resource: string, body: object, token = root, code = 200) {
    const res = await fetch(bao.url + '/v1/' + resource, {
      method: 'POST',
      headers: { 'X-Vault-Token': token, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    })
    assert.equal(res.status, code, resource)
    return res.status === 200 ? res.json() : undefined
  }
  await post(path, { data })
  await post(
    'sys/policies/acl/mira',
    { policy: 'path "' + path + '" { capabilities = ["read"] }' },
    root,
    204,
  )
  const reader = (
    await post('auth/token/create', { policies: ['mira'], ttl: '20m', no_default_policy: true })
  ).auth.client_token
  await post(path, { data: { MIRA_MASTER_KEY: 'invalid' } }, reader, 403)
  const source = {
    MIRA_BAO_URL: bao.url,
    MIRA_BAO_PATH: path,
    MIRA_BAO_TOKEN_FILE: lab.file('bao.token', reader),
  }

  return { source, post, reader, root }
}
