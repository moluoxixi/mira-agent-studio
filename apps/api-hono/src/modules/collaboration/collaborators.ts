import { isBrief } from '@mira/contracts/agent-brief'
import { bindingKey, isToolSet } from '@mira/contracts/tool-binding'
import {
  Failure,
  asObject,
  bool,
  changed,
  hash,
  id,
  list,
  positive,
  type Actor,
  type Database,
  type Json,
} from '../core/public.ts'
import { fields, type Deployments } from '../release/public.ts'
import { CollaborationStore } from './store.generated.ts'

const projection = (edge: Json) => (edge.inventory === true ? 'text,inventory' : 'text')
const lookup = (config: Json) =>
  isToolSet(config.tools) && config.tools.some((t) => bindingKey(t) === 'stock_lookup')

export class Collaborators {
  readonly #links: CollaborationStore
  private readonly enabled: boolean
  private readonly deployments: Deployments

  constructor(db: Database, deployments: Deployments) {
    this.#links = new CollaborationStore(db)
    this.enabled = db.enabled('collaboration')
    this.deployments = deployments
  }

  visible(a: Actor) {
    return this.deployments.visible(a, null, 'delegate').map((v) => v.summary())
  }

  edges(config: Json) {
    if (!this.enabled) throw Failure.forbidden()
    return 'collaborators' in config ? list(config, 'collaborators', 2).map(asObject) : []
  }

  target(a: Actor, edge: Json, continuing: boolean) {
    const child = this.deployments.current(a, id(edge, 'basisId'), 'delegate', continuing)
    if (
      child.agent !== id(edge, 'agentId') ||
      child.version !== positive(edge, 'version') ||
      !fields(child.basis).has('text')
    )
      throw Failure.forbidden()
    if (
      edge.inventory === true &&
      (!lookup(child.config) || !fields(child.basis).has('inventory') || !fields(child.basis).has('tools'))
    )
      throw Failure.forbidden()
    return child
  }

  validate(a: Actor, agent: string, config: Json, version: number, continuing: boolean) {
    const path = new Set<string>(),
      stamps: string[] = []
    const walk = (name: string, current: Json, revision: number, inherited: readonly string[] = []) => {
      const limits = isBrief(current.brief) ? [...inherited, ...current.brief.restrictions] : inherited
      if (path.has(name)) throw new Failure(409, 'COLLABORATION_CYCLE')
      path.add(name)
      const children = this.edges(current)
      if (path.size > 2 && children.length) throw new Failure(409, 'COLLABORATION_LIMIT')
      const links = revision
        ? this.#links.collabLinks({ tenantId: a.tenant, agentId: name, version: revision })
        : []
      if (revision && links.length !== children.length) throw Failure.forbidden()
      for (const [index, edge] of children.entries()) {
        if (path.has(id(edge, 'agentId'))) throw new Failure(409, 'COLLABORATION_CYCLE')
        if (stamps.length >= 4) throw new Failure(409, 'COLLABORATION_LIMIT')
        if (edge.inventory === true && !lookup(current)) throw Failure.forbidden()
        const child = this.target(a, edge, continuing)
        if (!isToolSet(child.config.tools) || child.config.tools.some((t) => t.policy.effect === 'write'))
          throw Failure.forbidden()
        if (child.config.tools.some((t) => limits.includes(t.policy.action)))
          throw new Failure(409, 'CREATION_RESTRICTION')
        if (this.edges(child.config).length && !fields(child.basis).has('delegate')) throw Failure.forbidden()
        if (revision) {
          const link = links[index]
          if (
            child.agent !== link.other_agent ||
            child.id !== link.basis_id ||
            child.version !== link.other_version ||
            link.grant_rev !== child.basis.grant_rev ||
            bool(edge, 'required') !== (link.mandatory === 1) ||
            link.fields !== projection(edge)
          )
            throw Failure.forbidden()
        }
        stamps.push(hash(child.id, child.release.digest, child.basis.digest))
        walk(child.agent, child.config, child.version, limits)
      }
      path.delete(name)
    }
    walk(agent, config, version)
    return hash(...stamps)
  }

  freeze(a: Actor, agent: string, version: number, config: Json) {
    for (const [index, edge] of this.edges(config).entries()) {
      const child = this.target(a, edge, false)
      changed(
        this.#links.collabLink({
          tenantId: a.tenant,
          agentId: agent,
          version,
          position: index + 1,
          otherAgent: child.agent,
          otherVersion: child.version,
          basisId: child.id,
          grantRev: child.basis.grant_rev,
          mandatory: bool(edge, 'required') ? 1 : 0,
          fields: projection(edge),
        }),
      )
    }
  }
}
