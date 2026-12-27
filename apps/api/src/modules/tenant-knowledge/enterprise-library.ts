import { AsyncLocalStorage } from 'node:async_hooks'
import { fingerprint } from '@mira/runner/guards'
import type { Service } from '@mira/contracts/mcp'

// Request-local grants never include tokens. A review may have to prove both
// the reviewer's and submitter's access to the same binding independently.
type View = {
  workspace: string
  scope: string
  user: string
  service: Service
  validUntil: number
}
type Slot = Map<string, View>
const products: Record<string, string> = { ragflow: 'RAGFlow', dify: 'Dify', fastgpt: 'FastGPT' }
export class EnterpriseLibrary {
  private readonly context = new AsyncLocalStorage<Slot>()
  within<T>(fn: () => T) {
    return this.context.run(new Map(), fn)
  }
  clear(workspace: string, user: string) {
    this.context.getStore()?.delete(workspace + '/' + user)
  }
  grant(workspace: string, scope: string, user: string, tenant: string, data: Record<string, unknown>) {
    const slot = this.context.getStore()
    this.clear(workspace, user)
    const { provider, revision, bindingId, sourceId, state, canSearch, title } = data
    if (
      !slot ||
      state !== 'ready' ||
      canSearch === false ||
      typeof provider !== 'string' ||
      !Object.hasOwn(products, provider) ||
      !Number.isSafeInteger(revision) ||
      Number(revision) < 1 ||
      typeof bindingId !== 'string' ||
      !bindingId ||
      typeof sourceId !== 'string' ||
      !sourceId
    )
      return
    // The resource id names the single binding. A same-source repair changes
    // the authorization revision and egress receipt, never its resource id.
    const key = fingerprint([workspace, tenant, provider, bindingId]).slice(0, 28)
    const id = 'kb-' + key,
      source = 'source-' + key,
      cap = 'search-' + key
    const name = typeof title === 'string' ? title : products[provider] + ' · ' + sourceId
    const at = Number(revision)
    const service: Service = {
      id,
      source,
      name,
      at,
      homeTeam: workspace,
      enabled: true,
      type: 'external',
      description: products[provider] + ' · 按当前账号的企业授权检索，只读引用已有文档。',
      capabilities: [
        { id: cap, name: '检索企业知识库', kind: 'resource', desc: '按问题查找相关文档，返回原文片段和出处' },
      ],
      allowed: [cap],
      policy: {
        revision: at,
        scope: 'selected',
        grants: [{ id: user, level: 'search' }],
        wholeConfirmed: { source, at, by: 'enterprise' },
      },
    }
    slot.set(workspace + '/' + user, { workspace, scope, user, service, validUntil: Date.now() + 30000 })
  }
  service(workspace: string, user: string, scopeOf: (id: string) => string | undefined) {
    const slot = this.context.getStore()
    const v = slot?.get(workspace + '/' + user)
    const now = Date.now()
    if (!slot || !v || v.validUntil <= now || v.scope !== scopeOf(user)) return
    const service = structuredClone(v.service)
    for (const view of slot.values()) {
      if (
        view.user !== user &&
        view.workspace === workspace &&
        view.validUntil > now &&
        view.service.id === service.id &&
        view.service.at === service.at &&
        view.scope === scopeOf(view.user)
      )
        service.policy!.grants.push({ id: view.user, level: 'search' })
    }
    return service
  }
}
