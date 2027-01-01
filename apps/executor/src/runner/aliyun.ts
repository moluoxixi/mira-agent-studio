import { randomBytes } from 'node:crypto'
import { allow, check, fingerprint, uid } from '@mira/server/guards'

type Account = {
  apiUrl: string
  apiKey: string
  clientID: string
  account: string
  region: string
  templateID: string
}
type Allocation = {
  requestId: string
  binding: string
  timeoutSeconds: number
  deadline: number
  mount?: unknown
}
type Authority = {
  authorize: () => boolean | Promise<boolean>
  now?: () => number
  transportReserveMs?: number
  send?: (url: string, init: RequestInit) => Promise<Response>
}
type Receipt = { id: string; expiresAt: number }
export type StorageWitness = {
  clientID: string
  binding: string
  version: number
  metadata: Record<string, string>
  read(name: string): Promise<Buffer | undefined>
  write(name: string, bytes: Buffer): Promise<void>
  remove(name: string): Promise<void>
}
const valid = (id: unknown): id is string => typeof id === 'string' && /^[\w-]{1,96}$/.test(id)
const record = (data: unknown): data is Record<string, unknown> =>
  data !== null && typeof data === 'object' && !Array.isArray(data)
const pending = '资源待核对'
const invalidMount = '工作区挂载配置无效'

export function agenticMetadata(config: unknown) {
  check(record(config) && Object.keys(config).length === 3, invalidMount)
  const { storage, vpc, role } = config
  check(typeof role === 'string' && /^acs:ram::\d{16}:role\/[\w.-]{1,64}$/.test(role), invalidMount)
  check(
    record(storage) &&
      Object.keys(storage).length === 3 &&
      Array.isArray(storage.mountPoints) &&
      storage.mountPoints.length === 1,
    invalidMount,
  )
  const { userID, groupID } = storage
  for (const id of [userID, groupID])
    check(typeof id === 'number' && Number.isInteger(id) && id > 0 && id < 2 ** 32 - 1, invalidMount)
  const point: unknown = storage.mountPoints[0]
  check(record(point) && Object.keys(point).length === 2 && point.mountDir === '/mnt/mira', invalidMount)
  const { serverAddr, mountDir } = point
  check(
    typeof serverAddr === 'string' &&
      serverAddr.length <= 128 &&
      /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}:(?:\/[a-zA-Z0-9_-][a-zA-Z0-9._-]*)+$/.test(
        serverAddr,
      ),
    invalidMount,
  )
  check(record(vpc) && Object.keys(vpc).length === 3, invalidMount)
  const { vpcId, securityGroupId, vSwitchIds } = vpc
  check(
    valid(vpcId) &&
      vpcId.startsWith('vpc-') &&
      valid(securityGroupId) &&
      securityGroupId.startsWith('sg-') &&
      Array.isArray(vSwitchIds) &&
      vSwitchIds.length > 0 &&
      vSwitchIds.length <= 32 &&
      vSwitchIds.every((id) => valid(id) && id.startsWith('vsw-')) &&
      new Set(vSwitchIds).size === vSwitchIds.length,
    invalidMount,
  )
  return {
    'fc.sandbox.storage.agenticfs': JSON.stringify({
      userID,
      groupID,
      mountPoints: [{ serverAddr, mountDir }],
    }),
    'fc.sandbox.network.vpc': JSON.stringify({ vpcId, securityGroupId, vSwitchIds }),
    'fc.sandbox.auth.role': role,
  }
}

// This installation supports only the local protocol double. The API key never leaves loopback.
export function openAliyun(
  account: Account,
  intent: Allocation,
  { authorize, now = Date.now, send = fetch, transportReserveMs = 0 }: Authority,
) {
  const { apiUrl, apiKey, clientID, templateID, region } = account
  const { requestId, binding, timeoutSeconds, deadline } = intent
  check(
    /^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(apiUrl) &&
      new URL(apiUrl).origin === apiUrl &&
      /^mira-mock-[a-f0-9-]{32,36}$/.test(apiKey) &&
      [templateID, clientID, account.account, region, requestId].every(valid) &&
      /^[0-9a-f]{64}$/.test(binding) &&
      Number.isSafeInteger(timeoutSeconds) &&
      timeoutSeconds >= 1 &&
      timeoutSeconds <= 86400 &&
      Number.isSafeInteger(deadline),
    '仅允许本机模拟环境',
  )
  check(
    Number.isSafeInteger(transportReserveMs) && transportReserveMs >= 0 && transportReserveMs <= 5000,
    pending,
  )
  const mount = intent.mount === undefined ? undefined : agenticMetadata(intent.mount)
  const metadata = {
    'mira-request': requestId,
    'mira-scope': fingerprint([account.account, region, clientID, templateID, binding]),
    ...mount,
  }
  let issued = false,
    connected = false,
    verified = false,
    retiring = false
  let channel: { id: string; token: string; expiresAt: number } | undefined
  let identity: string | undefined
  let released: 'pending' | 'accepted' = 'pending'
  async function request(method: string, path: string, body?: unknown) {
    allow(await authorize())
    const res = await send(apiUrl + path, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    check(res.headers.get('x-mira-mock') === 'aliyun-sandbox' && res.ok, pending)
    return res
  }
  function receipt(info: unknown, view: 'list' | 'detail'): Receipt {
    check(
      record(info) &&
        valid(info.sandboxID) &&
        info.clientID === clientID &&
        info.templateID === templateID &&
        info.state === 'running' &&
        typeof info.endAt === 'string',
      pending,
    )
    // 列表通常省略策略字段。若有值，仍须与随后必查的详情一致。
    const { allowInternetAccess, network, lifecycle } = info
    check(
      (allowInternetAccess === false || (view === 'list' && allowInternetAccess === undefined)) &&
        ((record(network) && network.allowPublicTraffic === false) ||
          (view === 'list' && network === undefined)) &&
        ((record(lifecycle) && lifecycle.onTimeout === 'kill' && lifecycle.autoResume === false) ||
          (view === 'list' && lifecycle === undefined)),
      pending,
    )
    const tags = info.metadata
    check(record(tags) && Object.entries(metadata).every(([key, value]) => tags[key] === value), pending)
    const expiresAt = Date.parse(info.endAt)
    check(expiresAt > now() && expiresAt <= deadline, pending)
    return { id: info.sandboxID, expiresAt }
  }
  async function inspect(id: string) {
    check(valid(id) && (!identity || id === identity), pending)
    const current = receipt(await (await request('GET', '/sandboxes/' + id)).json(), 'detail')
    check(current.id === id && (!identity || id === identity), pending)
    identity = id
    return current
  }
  async function confirm(expected: Receipt) {
    const current = await inspect(expected.id)
    check(current.expiresAt === expected.expiresAt, pending)
    return current
  }
  async function reconcile(): Promise<Receipt | undefined> {
    issued = true
    const query = new URLSearchParams({
      metadata: new URLSearchParams({ 'mira-request': requestId }).toString(),
      limit: '50',
    })
    const seen = new Set<string>()
    let match: Receipt | undefined
    try {
      for (let page = 0; page < 100; page++) {
        const result = await request('GET', '/v2/sandboxes?' + query)
        const list: unknown = await result.json()
        check(Array.isArray(list) && list.length <= 50, pending)
        for (const info of list) {
          check(!match, pending)
          match = receipt(info, 'list')
        }
        const next = result.headers.get('x-next-token')
        if (next === null) return match ? await confirm(match) : undefined
        check(next.length > 0 && next.length <= 1024 && !seen.has(next), pending)
        seen.add(next)
        query.set('nextToken', next)
      }
      // 触及分页上限仍有下一页，不能确认此前的命中唯一。
      return undefined
    } catch {
      return undefined
    }
  }
  async function accept(res: Response, expectedId?: string) {
    const info: unknown = await res.json()
    check(
      record(info) &&
        valid(info.sandboxID) &&
        (!expectedId || info.sandboxID === expectedId) &&
        info.templateID === templateID &&
        info.clientID === clientID &&
        typeof info.envdAccessToken === 'string' &&
        /^mock-envd-[a-f0-9]{32}$/.test(info.envdAccessToken),
      pending,
    )
    const receipt = await inspect(info.sandboxID)
    allow(await authorize())
    channel = { ...receipt, token: info.envdAccessToken }
    return receipt
  }
  async function create() {
    if (issued) return reconcile()
    issued = true
    const timeout = Math.min(timeoutSeconds, Math.floor((deadline - now() - transportReserveMs) / 1000))
    check(timeout > 0, '执行期限不足')
    try {
      const res = await request('POST', '/v2/sandboxes', {
        templateID,
        metadata,
        timeout,
        autoPause: false,
        autoResume: { enabled: false },
        allow_internet_access: false,
        network: { allowPublicTraffic: false },
      })
      check(res.status === 201, pending)
      return await accept(res)
    } catch {
      return reconcile()
    }
  }
  async function connect(receipt: Receipt) {
    if (connected || retiring || channel) return
    issued = connected = true
    try {
      const prior = await confirm(receipt)
      const timeout = Math.floor((prior.expiresAt - now() - transportReserveMs) / 1000)
      check(timeout > 0, pending)
      const res = await request('POST', '/v2/sandboxes/' + receipt.id + '/connect', { timeout })
      check(res.status === 200, pending)
      const next = await accept(res, receipt.id)
      check(next.expiresAt <= prior.expiresAt, pending)
      return next
    } catch {
      channel = undefined
      await reconcile()
      return undefined
    }
  }
  async function release(receipt: Receipt) {
    if (retiring) return released
    retiring = issued = true
    channel = undefined
    try {
      const prior = await confirm(receipt)
      const res = await request('DELETE', '/sandboxes/' + prior.id)
      if (res.status === 204) released = 'accepted'
    } catch {
      await reconcile()
    }
    return released
  }
  async function file(name: string, body?: Buffer) {
    check(
      /^(workspace|artifacts|harness)\//.test(name) &&
        name.length <= 480 &&
        !/[\x00-\x1f\x7f\\%]/.test(name) &&
        name.split('/').every((s) => s && !s.startsWith('.')) &&
        (!body || body.length <= 2097152),
      invalidMount,
    )
    allow(await authorize())
    check(channel && !retiring && channel.expiresAt > now(), pending)
    const res = await send(apiUrl + '/files?' + new URLSearchParams({ path: '/mnt/mira/' + name }), {
      method: body ? 'POST' : 'GET',
      body: body && new Uint8Array(body),
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
      headers: {
        'E2b-Sandbox-Id': channel.id,
        'X-Access-Token': channel.token,
        'Content-Type': 'application/octet-stream',
      },
    })
    check(
      res.status === 200 &&
        res.headers.get('x-mira-mock') === 'aliyun-sandbox' &&
        Number(res.headers.get('content-length')) <= 2097152,
      invalidMount,
    )
    const data = Buffer.from(await res.arrayBuffer())
    allow(await authorize())
    return data
  }
  async function prove(store: StorageWitness, version: number) {
    verified = false
    if (
      !channel ||
      channel.expiresAt <= now() ||
      retiring ||
      !mount ||
      store.clientID !== clientID ||
      store.binding !== binding ||
      store.version !== version ||
      Object.entries(mount).some(([k, v]) => store.metadata[k] !== v)
    )
      return false
    const a = 'workspace/probe-' + uid(),
      b = 'workspace/probe-' + uid()
    const input = randomBytes(32),
      output = randomBytes(32)
    try {
      allow(await authorize())
      try {
        await store.write(a, input)
        check((await file(a)).equals(input), invalidMount)
        await file(b, output)
        check((await store.read(b))?.equals(output), invalidMount)
      } finally {
        await Promise.all([store.remove(a), store.remove(b)])
      }
      verified = await authorize()
    } catch {
      verified = false
    }
    return verified
  }
  return {
    create,
    reconcile,
    connect,
    release,
    prove,
    async read(name: string) {
      allow(verified)
      return file(name)
    },
    async write(name: string, body: Buffer) {
      allow(verified)
      await file(name, body)
    },
  }
}
