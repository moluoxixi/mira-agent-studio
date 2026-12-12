import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
import { type Lab, secret, live, listen, close } from './engine.ts'

export async function prepareSSO(lab: Lab, tls: { key: string; crt: string }) {
  const { key, crt } = tls
  const reservation = createServer()
  const port = Number(new URL(await listen(reservation)).port)
  lab.after(() => close(reservation))
  const issuer = 'https://127.0.0.1:' + port + '/realms/mira'
  const password = secret() + 'Ao3!',
    clientSecret = secret()
  const subjects = { manager: randomUUID(), clerk: randomUUID(), lead: randomUUID() }
  const env = {
    MIRA_REQUIRE_LOGIN: '1',
    MIRA_OIDC_ISSUER: issuer,
    MIRA_OIDC_CLIENT_ID: 'mira-web',
    MIRA_OIDC_CLIENT_SECRET: clientSecret,
  }
  async function start(base: string) {
    const realm = {
      realm: 'mira',
      enabled: true,
      sslRequired: 'all',
      accessTokenLifespan: 240,
      registrationAllowed: false,
      clients: [
        {
          clientId: 'mira-web',
          name: 'Mira Web',
          enabled: true,
          protocol: 'openid-connect',
          publicClient: false,
          clientAuthenticatorType: 'client-secret',
          secret: clientSecret,
          standardFlowEnabled: true,
          directAccessGrantsEnabled: false,
          attributes: { 'standard.token.exchange.enabled': 'true', 'pkce.code.challenge.method': 'S256' },
          redirectUris: [base + '/api/oidc/callback'],
          fullScopeAllowed: false,
          protocolMappers: ['stock', 'mira-peer'].map((audience) => ({
            name: audience + '-audience',
            protocol: 'openid-connect',
            protocolMapper: 'oidc-audience-mapper',
            config: {
              'included.client.audience': audience,
              'access.token.claim': 'true',
              'id.token.claim': 'false',
            },
          })),
        },
        ...['stock', 'mira-peer'].map((clientId) => ({
          clientId,
          protocol: 'openid-connect',
          enabled: true,
          bearerOnly: true,
          publicClient: false,
        })),
      ],
      users: Object.entries(subjects).map(([username, id]) => ({
        id,
        username,
        enabled: true,
        emailVerified: true,
        email: username + '@example.test',
        firstName: username,
        lastName: 'QA',
        credentials: [{ type: 'password', value: password, temporary: false }],
      })),
    }
    await close(reservation)
    await lab.service('keycloak', {
      ports: [8443],
      publish: { 8443: port },
      mem: 1050,
      env: {
        KC_HOSTNAME_STRICT: 'false',
        KC_HTTPS_CERTIFICATE_FILE: '/opt/keycloak/conf/server.crt',
        KC_HTTPS_CERTIFICATE_KEY_FILE: '/opt/keycloak/conf/server.key',
        KC_HTTP_ENABLED: 'false',
        JAVA_OPTS_KC_HEAP: '-Xms128m -Xmx512m',
        KC_LOG_LEVEL: 'WARN',
      },
      mounts: [
        [crt, '/opt/keycloak/conf/server.crt'],
        [key, '/opt/keycloak/conf/server.key'],
        [
          lab.file('mira-realm.json', JSON.stringify(realm), true),
          '/opt/keycloak/data/import/mira-realm.json',
        ],
      ],
      cmd: ['start-dev', '--import-realm'],
    })
    await live(issuer + '/.well-known/openid-configuration', 125000)
  }
  // The code flow uses only throw-away users in this temporary Keycloak realm.
  async function session(base: string, username: string, code?: unknown) {
    const begin = await fetch(base + '/api/oidc', {
      method: 'POST',
      headers: { Origin: base, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    })
    assert.equal(begin.status, 200)
    const flow = begin.headers.getSetCookie()[0].split(';')[0]
    const request = new URL((await begin.json()).url)
    assert.equal(request.origin, new URL(issuer).origin)
    assert.equal(request.searchParams.get('code_challenge_method'), 'S256')
    const signIn = await fetch(request, { redirect: 'manual' })
    const page = await signIn.text()
    const action = page.match(/<form[^>]+action="([^"]+)"/)?.[1].replaceAll('&amp;', '&')
    assert.ok(action && action.startsWith(issuer + '/login-actions/'), 'Keycloak 登录表单不可用')
    const cookie = signIn.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    const answer = await fetch(action, {
      method: 'POST',
      redirect: 'manual',
      headers: { Cookie: cookie, Origin: request.origin },
      body: new URLSearchParams({ username, password, credentialId: '' }),
    })
    const callback = answer.headers.get('location')
    assert.ok(
      callback && callback.startsWith(base + '/api/oidc/callback?'),
      '未收到授权码回调 · HTTP ' + answer.status,
    )
    const end = await fetch(callback, { redirect: 'manual', headers: { Cookie: flow } })
    assert.equal(end.headers.get('location'), '/', '企业登录未完成')
    const name = base.startsWith('https://') ? '__Host-mira_session=' : 'mira_session='
    const token = end.headers
      .getSetCookie()
      .find((c) => c.startsWith(name))
      ?.split(';')[0]
      .slice(name.length)
    assert.ok(token)
    return token
  }
  return { issuer, start, session, env, clientSecret, subjects }
}
