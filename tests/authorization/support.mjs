import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { createHash, randomBytes } from 'node:crypto'
import assert from 'node:assert/strict'

import { setTimeout as pause } from 'node:timers/promises'
export async function eventually(check) {
  for (let i = 0; i < 80; i++) {
    if (await check()) return
    await pause(75)
  }
  assert.fail('未在限定时间内收到预期结果')
}
export const random = () => randomBytes(32).toString('base64url')
export const sha = (value) => createHash('sha256').update(value).digest('base64url')
export const basic = (client, secret) => 'Basic ' + Buffer.from(client + ':' + secret).toString('base64')
export async function origin() {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const { port } = probe.address()
  await new Promise((resolve) => probe.close(resolve))
  return 'http://127.0.0.1:' + port
}
export function data(t) {
  const path = mkdtempSync(join(tmpdir(), 'mira-iam-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}
export function browser() {
  const cookies = new Map()
  const go = async (url, form, headers = {}, json = false) => {
    const u = new URL(url)
    const jar = cookies.get(u.origin) ?? new Map()
    cookies.set(u.origin, jar)
    const outbound = {
      cookie: [...jar].map(([k, v]) => k + '=' + v).join('; '),
      ...(form ? { origin: u.origin } : {}),
      ...(json ? { 'content-type': 'application/json' } : {}),
      ...headers,
    }
    if (outbound.origin === null) delete outbound.origin
    const res = await fetch(url, {
      method: form ? 'POST' : 'GET',
      headers: outbound,
      body: form ? (json ? JSON.stringify(form) : new URLSearchParams(form)) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(10000),
    })
    for (const pair of res.headers.getSetCookie()) {
      const entry = pair.split(';')[0],
        idx = entry.indexOf('=')
      if (entry.endsWith('=')) jar.delete(entry.slice(0, idx))
      else jar.set(entry.slice(0, idx), entry.slice(idx + 1))
    }
    const location = res.headers.get('location')
    const body = await res.text()
    const result = {
      status: res.status,
      location: location ? new URL(location, url).href : undefined,
      body,
      data: res.headers.get('content-type')?.includes('json') ? JSON.parse(body) : undefined,
      headers: res.headers,
    }
    return result
  }
  const login = async (url, account, password, deny = false) => {
    const signIn = new URL(url).searchParams.get('scope') === 'openid'
    for (let i = 0; i < 15; i++) {
      let r = await go(url)
      if (r.status === 200 && r.body.includes('name="decision"')) {
        assert.equal(r.headers.get('referrer-policy'), 'same-origin', '同源表单必须保留 Origin')
        const csrf = r.body.match(/name="csrf" value="([^"]+)"/)?.[1]
        const credentials = r.body.includes('name="password"') ? { account, password } : {}
        if (signIn && !credentials.account) {
          assert.match(r.body, /使用企业身份登录.+<\/p>\s*<details>.*openid.*<\/details>/)
        }
        r = await go(url, { ...credentials, csrf, decision: deny ? 'deny' : 'allow' })
      }
      assert.ok(r.location, 'unexpected login ' + r.status + ' ' + r.body.slice(0, 180))
      url = r.location
      const destination = new URL(url)
      if (destination.searchParams.has('code') || destination.searchParams.has('error')) return destination
    }
    throw Error('login did not finish')
  }
  return { go, login, cookies }
}
export async function token(issuer, fields, client, secret) {
  return browser().go(
    issuer + '/token',
    secret ? fields : { client_id: client, ...fields },
    secret ? { authorization: basic(client, secret) } : {},
  )
}
export function authorize(issuer, client, scope, resource, redirect_uri, verifier, extra = {}) {
  return (
    issuer +
    '/auth?' +
    new URLSearchParams({
      client_id: client,
      response_type: 'code',
      state: random(),
      ...(!resource ? { nonce: random() } : {}),
      scope,
      redirect_uri,
      code_challenge: sha(verifier),
      code_challenge_method: 'S256',
      ...(resource ? { resource } : {}),
      ...extra,
    })
  )
}
export function authority(issuer, folder, clients) {
  return {
    issuer,
    folder,
    guard: join(folder, 'fence.db'),
    tenant: 'org',
    key: random(),
    cookie: random(),
    clients,
  }
}
