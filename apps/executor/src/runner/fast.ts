import { isDeepStrictEqual } from 'node:util'
import { check, fingerprint } from '@mira/server/guards'

const policy = 'Fast 1.3.0 套件与请求不匹配'
const label = /^[\da-zA-Z](?:[\w.-]{0,61}[\da-zA-Z])?$/

export function fastRequest(input: Record<string, unknown>) {
  const {
    version,
    requestId,
    timeoutSeconds: timeout,
    saveReserveSeconds: reserve,
    idleDestroySeconds,
    network,
    templateId,
    image,
    ...extra
  } = input
  check(
    version === '1.3.0' &&
      !Object.keys(extra).length &&
      typeof requestId === 'string' &&
      label.test(requestId) &&
      typeof timeout === 'number' &&
      Number.isSafeInteger(timeout) &&
      timeout >= 60 &&
      timeout <= 86400 &&
      typeof reserve === 'number' &&
      Number.isSafeInteger(reserve) &&
      reserve > 0 &&
      reserve < timeout &&
      idleDestroySeconds === 0 &&
      network === 'deny',
    policy,
  )
  const fields = {
    timeout,
    metadata: { 'mira-request': requestId },
    networkPolicy: { defaultAction: 'deny', egress: [] },
  }
  if (templateId !== undefined) {
    check(typeof templateId === 'string' && label.test(templateId) && image === undefined, policy)
    return { ...fields, templateId }
  }
  check(typeof image === 'string' && /^[a-z0-9][a-z0-9./:_-]{1,240}@sha256:[a-f0-9]{64}$/.test(image), policy)
  return { ...fields, image: { uri: image }, entrypoint: ['python', '-IBu', '/opt/mira/worker.py'] }
}

export type FastResource = {
  requestId: string
  uid: string
  id: string
  epoch: number
  allocatedAt: number
  expiresAt: number
  runtimeReady: boolean
  dataPlaneReady: boolean
  endpoint: string
  stopped: boolean
}
type Request = ReturnType<typeof fastRequest>
type Intent = {
  request: Request
  epoch: number
  origin: string
  deadline: number
  saveReserveSeconds: number
}
export type FastGateway = {
  origin: string
  create(request: Request): Promise<void>
  list(requestId: string): Promise<FastResource[]>
  delete(id: string, uid: string): Promise<void>
}

// An adapter belongs to one allocation. After a restart only the control plane may issue a new create intent.
export function openFast(gateway: FastGateway, now = Date.now) {
  const trustedOrigin = gateway.origin
  let sent = false,
    deleting = false
  let pinned: string | undefined
  let identity: Pick<FastResource, 'id' | 'uid'> | undefined
  function bind(intent: Intent) {
    const { origin, request, epoch, deadline, saveReserveSeconds } = intent
    check(request && typeof request === 'object' && typeof origin === 'string', policy)
    check(
      origin === trustedOrigin &&
        (origin === 'local' ||
          (origin.startsWith('https://') && URL.canParse(origin) && new URL(origin).origin === origin)),
      policy,
    )
    check(Number.isSafeInteger(epoch) && epoch > 0 && Number.isSafeInteger(deadline), policy)
    const verified = fastRequest({
      version: '1.3.0',
      network: 'deny',
      idleDestroySeconds: 0,
      saveReserveSeconds,
      requestId: request?.metadata?.['mira-request'],
      timeoutSeconds: request?.timeout,
      ...('image' in request ? { image: request.image?.uri } : { templateId: request.templateId }),
    })
    check(isDeepStrictEqual(request, verified), policy)
    const key = fingerprint([verified, origin, epoch, deadline, saveReserveSeconds])
    if (pinned !== undefined) check(pinned === key, policy)
    pinned = key
    return { origin, request: verified, epoch, deadline, saveReserveSeconds }
  }
  async function lookup(intent: Intent) {
    const requestId = intent.request.metadata['mira-request']
    const listed = await gateway.list(requestId).catch(() => [])
    if (!Array.isArray(listed) || listed.length !== 1) return
    const item = listed[0]
    if (
      item?.requestId === requestId &&
      typeof item.id === 'string' &&
      label.test(item.id) &&
      typeof item.uid === 'string' &&
      label.test(item.uid) &&
      item.epoch === intent.epoch
    ) {
      identity ??= { id: item.id, uid: item.uid }
      if (item.id !== identity.id || item.uid !== identity.uid) return
      return item
    }
    return undefined
  }
  async function reconcile(intent: Intent) {
    intent = bind(intent)
    sent = true
    const item = await lookup(intent)
    const at = now()
    if (
      item &&
      !deleting &&
      item.runtimeReady === true &&
      item.dataPlaneReady === true &&
      item.stopped === false &&
      Number.isSafeInteger(item.allocatedAt) &&
      item.allocatedAt >= 0 &&
      item.allocatedAt <= at &&
      Number.isSafeInteger(item.expiresAt) &&
      item.expiresAt <= Math.min(intent.deadline, item.allocatedAt + intent.request.timeout * 1000) &&
      item.expiresAt > at + intent.saveReserveSeconds * 1000 &&
      item.endpoint === intent.origin + '/' + item.id
    )
      return item
    return undefined
  }
  return {
    reconcile,
    async allocate(intent: Intent) {
      intent = bind(intent)
      if (!sent && !deleting) {
        check(now() + intent.saveReserveSeconds * 1000 < intent.deadline, policy)
        sent = true
        await gateway.create(intent.request).catch(() => undefined)
      }
      return reconcile(intent)
    },
    async stop(intent: Intent, resource: FastResource) {
      intent = bind(intent)
      sent = true
      if (resource.requestId !== intent.request.metadata['mira-request'] || resource.epoch !== intent.epoch)
        return false
      let current = await lookup(intent)
      if (!current || current.uid !== resource.uid || current.id !== resource.id) return false
      if (current.stopped === false && !deleting) {
        deleting = true
        await gateway.delete(current.id, current.uid).catch(() => undefined)
        current = await lookup(intent)
      }
      return (
        current?.id === resource.id &&
        current.uid === resource.uid &&
        current.stopped === true &&
        current.runtimeReady === false &&
        current.dataPlaneReady === false
      )
    },
  }
}
