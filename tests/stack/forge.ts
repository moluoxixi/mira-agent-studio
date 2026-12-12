import assert from 'node:assert/strict'
import { isIPv4 } from 'node:net'
import { docker, type Lab, live, secret, until } from './engine.ts'
import { inventory } from './inventory.ts'
import type { TestContext } from 'node:test'

type Personal = { verify: (token: string) => Promise<string>; acl: Map<string, string> }
export async function contextForge(lab: Lab, t: TestContext, personal?: Personal) {
  const { pin } = await lab.image('contextforge')
  const address = await docker(
    'run',
    '--rm',
    '--pull=never',
    '--entrypoint',
    'python',
    pin,
    '-c',
    'import socket;print(socket.gethostbyname("host.docker.internal"))',
  )
  assert.ok(isIPv4(address))
  const key = secret()
  const upstream = await inventory(
    lab,
    personal
      ? async (token) => (token ? personal.verify(token) : 'catalog-only')
      : async (token) => {
          if (token !== key) throw Error('需要服务身份')
          return 'sample'
        },
    personal?.acl || new Map([['sample', '61']]),
  )
  const email = 'operator@example.test'
  const service = await lab.service('contextforge', {
    mem: 1250,
    ports: [4444],
    env: {
      HOST: '0.0.0.0',
      PORT: '4444',
      DEFAULT_USER_PASSWORD: secret() + 'Xx3!',
      IDENTITY_CLAIMS_SECRET: secret(),
      PLATFORM_ADMIN_EMAIL: email,
      PLATFORM_ADMIN_PASSWORD: secret() + 'Aa1!',
      BASIC_AUTH_PASSWORD: secret() + 'Bb2!',
      JWT_SECRET_KEY: secret(),
      AUTH_ENCRYPTION_SECRET: secret(),
      MCPGATEWAY_UI_ENABLED: 'false',
      MCPGATEWAY_ADMIN_API_ENABLED: 'true',
      SSRF_ALLOWED_NETWORKS: JSON.stringify([address + '/32']),
      SSRF_ALLOW_PRIVATE_NETWORKS: 'false',
      SSRF_ALLOW_LOCALHOST: 'false',
      WORKERS: '1',
      GUNICORN_WORKERS: '1',
      LOG_LEVEL: 'WARNING',
      DATABASE_URL: 'sqlite:////tmp/mira.db',
      ENVIRONMENT: 'development',
    },
  })
  await live(service.url + '/health', 155000)
  const issue = async (admin = false) => {
    const result = await docker(
      'exec',
      service.id,
      'python',
      '-m',
      'mcpgateway.utils.create_jwt_token',
      '--username',
      email,
      '--exp',
      '5',
      ...(admin ? ['--admin'] : []),
    )
    const token = result.match(/eyJ[\w-]+\.[\w-]+\.[\w-]+/)?.[0]
    assert.ok(token, '未能签发本次验收使用的 ContextForge 临时授权')
    return token
  }
  const admin = await issue(true)
  async function call(path: string, data?: object) {
    const res = await fetch(service.url + path, {
      headers: { Authorization: 'Bearer ' + admin, 'Content-Type': 'application/json' },
      method: data ? 'POST' : 'GET',
      body: data ? JSON.stringify(data) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    })
    assert.ok(res.ok, path + ' · HTTP ' + res.status)
    return res.json()
  }
  const registration = await call('/gateways', {
    name: 'stock',
    url: upstream.url.replace('127.0.0.1', 'host.docker.internal'),
    transport: 'STREAMABLEHTTP',
    ...(personal ? { auth_type: 'none' } : { auth_type: 'bearer', auth_token: key }),
    visibility: 'public',
  })
  t.diagnostic(
    '发现状态 ' + (registration.status || registration.enabled || registration.reachable || '已登记'),
  )
  let recorded = false
  const tool = await until(
    '网关工具目录',
    async () => {
      const list = await call('/tools')
      const tools = Array.isArray(list) ? list : list.tools || []
      if (tools.length && !recorded) {
        recorded = true
        t.diagnostic('目录 ' + tools.map((t: any) => t.name).join(','))
      }
      return tools.find((x: any) =>
        x.name
          .toLowerCase()
          .replace(/[^a-z]/g, '')
          .includes('lookupstock'),
      )
    },
    30000,
  )
  const exposed = await call('/servers', {
    server: { name: 'inventory', description: '货品查询', associated_tools: [tool.id] },
    visibility: 'public',
  })
  assert.ok(exposed.id)
  const access = await issue()
  const url = service.url + '/servers/' + exposed.id + '/mcp'
  return { url, access, upstream, key, admin }
}
