import type { TestContext } from 'node:test'
export function browserFetch(t: TestContext, base: string, cookie: string) {
  const transport = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (path: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(path), base)
    if (url.origin !== base) throw Error('仅允许本次临时服务')
    const headers = new Headers(init.headers)
    headers.set('cookie', cookie)
    if (init.method === 'POST') headers.set('origin', base)
    return transport(url, { ...init, headers })
  })
}
