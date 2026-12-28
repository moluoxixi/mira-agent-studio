import { isCapabilityRef, type CapabilityRef, type CapabilityDescription } from '@mira/contracts/capabilities'
import type { Db03Access } from '../access/public.ts'
import type { Db03Enterprise } from '../enterprise/public.ts'
import {
  Failure,
  found,
  space,
  type Database,
  type Db03Actor,
  type Json,
  type Routes,
  type Views,
} from '../core/public.ts'
import { deploymentFact, knowledgeFact, localFact, offerFact, summary } from './events.ts'
import { CapabilityGateway } from './gateway.ts'

type Assets = { allowed(a: Db03Actor, target: string, item: string): Views['CatalogGetView'] }
type Knowledge = {
  ready(
    a: Db03Actor,
    version: number,
    purpose: 'search',
  ): { binding: string | null; source: { title: string }; digest: string }
}
type Deployments = {
  current(
    a: Db03Actor,
    id: string,
    purpose: 'chat' | 'delegate',
    continuing: boolean,
  ): { release: Views['AgentReleaseView'] }
}

type Descriptions = (
  a: Db03Actor,
  capabilityId: string,
  digest: string,
) => CapabilityDescription['description'] | null

/** Consult one complete, current path to the exact resource before disclosing its summary. */
export class Db03Capabilities {
  static readonly ROUTES: Routes = { capabilities: ['describe'] }
  private readonly db: Database
  private readonly access: Db03Access
  private readonly knowledge: Knowledge | null
  private readonly content: Assets | null
  private readonly gateway: CapabilityGateway | null
  private deployments: Deployments | null = null
  private descriptions?: Descriptions

  constructor(
    db: Database,
    access: Db03Access,
    content: Assets | null,
    knowledge: Knowledge | null,
    enterprise: Db03Enterprise | null,
  ) {
    this.db = db
    this.access = access
    this.knowledge = knowledge
    this.content = content
    this.gateway = db.enabled('onboarding') ? new CapabilityGateway(db, access, found(enterprise)) : null
    if (!this.gateway && !content && !knowledge) throw Failure.invalid()
  }
  attach(deployments: Deployments) {
    this.deployments = deployments
  }
  attachDescriptions(descriptions: Descriptions) {
    this.descriptions = descriptions
  }
  reviewed(a: Db03Actor, result: CapabilityDescription) {
    const approval = this.descriptions?.(a, result.capabilityId, result.definition.digest)
    if (approval) result.description = approval
    return result
  }

  handle(a: Db03Actor, operation: string, input: Json) {
    if (operation !== 'capabilities.describe') throw Failure.invisible()
    return this.describe(a, input)
  }
  async syncGateway(a: Db03Actor) {
    return this.gateway ? this.gateway.sync(a) : false
  }

  async lookupGateway(a: Db03Actor, refs: CapabilityRef[]) {
    if (!refs.length || !this.gateway) return new Map<string, CapabilityDescription>()
    return this.gateway.lookup(a, refs)
  }

  async lookup(a: Db03Actor, refs: CapabilityRef[]) {
    const results = await this.lookupGateway(a, refs)
    if (this.descriptions && results.size)
      this.db.transaction(() => {
        for (const item of results.values()) this.reviewed(a, item)
      })
    return results
  }

  async describe(a: Db03Actor, ref: unknown, lookupOnly = false): Promise<CapabilityDescription> {
    if (!isCapabilityRef(ref)) throw Failure.invalid()
    const scope = space(a)
    const guard = () => {
      this.access.require(a, 'capabilities.describe')
      return this.access.member(a, scope)
    }
    const epoch = this.db.transaction(guard)
    try {
      if (ref.kind === 'tool' || ref.kind === 'service') {
        const result = await found(this.gateway).describe(
          a,
          ref.kind === 'tool' ? ref : { ...ref, kind: 'service' },
          lookupOnly,
        )
        if (!this.descriptions) return result
        return this.db.transaction(() => {
          if (guard() !== epoch) throw Failure.invisible()
          this.access.require(a, 'enterprise.read')
          this.access.require(a, 'onboarding.readResult')
          return this.reviewed(a, result)
        })
      }
      return this.db.transaction(() => {
        if (guard() !== epoch) throw Failure.invisible()
        return this.local(a, ref)
      })
    } catch (error) {
      if (!(error instanceof Failure) || error.status >= 500) throw error
      throw Failure.invisible()
    }
  }

  local(a: Db03Actor, ref: CapabilityRef) {
    this.access.require(a, 'capabilities.describe')
    switch (ref.kind) {
      case 'skill':
      case 'soul':
        return this.reviewed(a, this.asset(a, ref))
      case 'knowledge':
        return this.reviewed(a, this.source(a, ref))
      case 'agent':
        return this.reviewed(a, this.agent(a, ref))
      default:
        throw Failure.invisible()
    }
  }

  private author(a: Db03Actor) {
    return this.deployments !== null && this.access.permissions(a).has('agents.save')
  }

  private version(a: Db03Actor, kind: 'soul' | 'skill', spaceId: string, assetId: string, revision: number) {
    const query = { tenantId: a.tenant, spaceId, assetId, revision }
    return found(kind === 'skill' ? this.db.content.skillVersion(query) : this.db.content.soulVersion(query))
  }

  private asset(a: Db03Actor, ref: Extract<CapabilityRef, { kind: 'skill' | 'soul' }>) {
    const content = found(this.content)
    const { kind, version } = ref
    const target = { tenantId: a.tenant, spaceId: space(a) }
    const transfer =
      'itemId' in ref
        ? this.db.content.catalogAccepted({ ...target, itemId: ref.itemId })
        : this.db.content.catalogTransfer({ ...target, localId: ref.id })
    if (transfer && transfer.state !== 'installed') throw Failure.invisible()
    const rights = this.access.permissions(a)
    const bind = this.author(a) && rights.has('catalog.resolve')
    if ('id' in ref && (!transfer || transfer.delivery_mode === 'copy')) {
      this.access.require(a, kind + 's.list')
      const asset = this.version(a, kind, target.spaceId, ref.id, version)
      const fact = localFact(this.db, a, kind, ref.id, version, asset.title, asset.digest)
      return summary(this.db, fact, ref, transfer ? 'copy' : 'local', bind)
    }
    this.access.require(a, 'catalog.list')
    const item = 'itemId' in ref ? ref.itemId : found(transfer).item_id
    const offer = content.allowed(a, target.spaceId, item)
    if (
      offer.revision !== version ||
      offer.kind !== kind ||
      (transfer && transfer.delivery_mode !== offer.delivery_mode)
    )
      throw Failure.invisible()
    const asset = this.version(a, kind, offer.space_id, offer.asset_id, version)
    if (offer.asset_digest !== asset.digest || offer.title !== asset.title) throw Failure.invisible()
    const mode = offer.delivery_mode
    if (mode !== 'copy' && mode !== 'shared' && mode !== 'reference') throw Failure.invisible()
    const copy = mode === 'copy'
    const canAccept =
      !transfer &&
      rights.has('catalog.accept') &&
      (!copy || (rights.has(kind + 's.save') && rights.has(kind + 's.publish')))
    if ('id' in ref) this.access.require(a, 'catalog.resolve')
    return summary(
      this.db,
      offerFact(this.db, a, offer),
      ref,
      mode,
      !copy && bind && !!transfer,
      canAccept,
      copy && canAccept,
    )
  }

  private source(a: Db03Actor, ref: Extract<CapabilityRef, { kind: 'knowledge' | 'service' }>) {
    this.access.require(a, 'knowledge.status')
    this.access.require(a, 'knowledge.search')
    const check = found(this.knowledge).ready(a, ref.version, 'search')
    if (check.binding !== ref.id) throw Failure.invisible()
    const fact = knowledgeFact(this.db, a, ref.id, ref.version, space(a), check)
    return summary(this.db, fact, ref, 'knowledge', this.author(a))
  }

  private agent(a: Db03Actor, ref: Extract<CapabilityRef, { kind: 'agent' }>) {
    const deployments = found(this.deployments)
    const { id: agentId, version, basisId } = ref
    const tenantId = a.tenant
    if (!basisId) {
      this.access.require(a, 'agents.list')
      const release = found(this.db.release.agentRelease({ tenantId, agentId, version }))
      if (release.state !== 'active' || release.space_id !== space(a)) throw Failure.invisible()
      const fact = localFact(this.db, a, 'agent', agentId, version, release.title, release.digest)
      return summary(this.db, fact, ref, 'local')
    }
    const row = found(this.db.release.grantGet({ tenantId, basisId }))
    if (row.agent_id !== agentId || row.version !== version) throw Failure.invisible()
    const delegate = row.purpose === 'delegate'
    if (delegate && this.db.enabled('collaboration')) this.access.require(a, 'agents.collab.list')
    else if (row.purpose === 'chat') this.access.require(a, 'agents.available')
    else throw Failure.invisible()
    const selected = deployments.current(a, basisId, row.purpose, false)
    const fact = deploymentFact(this.db, a, row, selected.release)
    return summary(this.db, fact, ref, 'deployment', delegate && this.author(a))
  }
}
