import type { ActiveService } from '@mira/contracts/mcp'
import type { CapabilityDescription, CapabilityRef } from '@mira/contracts/capabilities'
import type { UpgradeKey, UpgradeSuggestion, UpgradeDifference } from '@mira/contracts/upgrades'
import { bindingKey, fromService, isToolSet } from '@mira/contracts/tool-binding'
import {
  Failure,
  asObject,
  conflict,
  digest,
  found,
  id,
  list,
  positive,
  space,
  type Json,
  type Views,
  type Db03Actor,
} from '../core/public.ts'
import type { Db03Capabilities } from '../capabilities/public.ts'
import type { Db03Agents } from '../release/public.ts'

export type Option = Views['UpgradeOptionsView']
export type GatewayProof = {
  descriptions: Map<string, CapabilityDescription>
  services: ActiveService[]
}
export function versionKey(row: Option): UpgradeKey {
  const { event_id: eventId, agent_id: agentId, version, source_id: sourceId, target_id: targetId } = row
  return {
    eventId,
    agentId,
    version,
    sourceId,
    targetId,
    stamp: digest([
      eventId,
      agentId,
      version,
      sourceId,
      targetId,
      row.digest,
      row.next_version,
      row.edits,
      row.modified,
    ]),
  }
}
export function ref(row: Option, target: boolean): CapabilityRef {
  const version = target ? row.target_version : row.source_version
  const kind = row.kind,
    id = row.resource_id
  if (kind === 'tool')
    return {
      kind,
      id,
      version,
      serviceId: row.reference_id,
      serviceVersion: target ? row.target_ref : row.source_ref,
    }
  if (kind === 'knowledge') return { kind, id, version }
  if (kind === 'skill' || kind === 'soul') return { kind, id, version }
  throw Failure.invisible()
}
function service(row: Option, target: boolean, proof: GatewayProof) {
  const version = target ? row.target_ref : row.source_ref
  const entry = found(proof.services.find((s) => s.serviceId === row.reference_id && s.version === version))
  if (entry.state !== 'published' || !entry.canBind) throw Failure.invisible()
  const tool = found(
    entry.tools.find(
      (t) =>
        t.name === row.resource_id && t.definitionDigest === (target ? row.target_digest : row.source_digest),
    ),
  )
  const granted = found(proof.descriptions.get(target ? row.target_id : row.source_id))
  if (
    !granted.access.bind ||
    granted.definition.digest !== tool.definitionDigest ||
    tool.toolVersion !== (target ? row.target_version : row.source_version)
  )
    throw Failure.invisible()
  return { entry, tool }
}
function toolChange(row: Option, proof: GatewayProof) {
  const before = service(row, false, proof),
    after = service(row, true, proof)
  const prev = before.tool,
    next = after.tool
  if (
    prev.approvalRevision !== next.approvalRevision ||
    prev.grantRevision !== next.grantRevision ||
    prev.installation !== next.installation ||
    before.entry.connectionId !== after.entry.connectionId ||
    prev.toolVersion > next.toolVersion ||
    before.entry.version >= after.entry.version ||
    row.asset_id !== before.entry.digest + '-' + prev.definitionDigest
  )
    throw Failure.invisible()
  let difference: UpgradeDifference = 'compatible'
  if (
    prev.operation !== next.operation ||
    prev.routeRevision > next.routeRevision ||
    (prev.routeRevision === next.routeRevision && prev.routeDigest !== next.routeDigest)
  )
    difference = 'route'
  else if (
    digest(prev.policy) !== digest(next.policy) ||
    prev.evidence !== next.evidence ||
    prev.action !== next.action ||
    prev.effect !== next.effect ||
    prev.quantityLimit !== next.quantityLimit
  )
    difference = 'policy'
  else if (
    digest(prev.parameters) !== digest(next.parameters) ||
    prev.fields.some((f) => !next.fields.some((n) => n.name === f.name && n.type === f.type))
  )
    difference = 'fields'
  else if (prev.business || next.business) {
    const evidence = (tool: typeof prev) =>
      tool.business
        ? {
            ...tool.business,
            outputs: tool.business.outputs.filter((o) => prev.fields.some((f) => f.name === o.name)),
          }
        : null
    if (digest(evidence(prev)) !== digest(evidence(next))) difference = 'definition'
  }
  const fields = prev.fields.map((f) => f.name)
  return {
    difference,
    service: { id: row.reference_id, from: row.source_ref, to: row.target_ref, fields, effect: next.effect },
    before,
    after,
  }
}
export function inspect(
  a: Db03Actor,
  row: Option,
  proof: GatewayProof,
  capabilities: Db03Capabilities,
  agents: Db03Agents,
  cache = new Map<string, CapabilityDescription>(),
): UpgradeSuggestion {
  const common = {
    key: versionKey(row),
    title: row.title,
    resourceId: row.resource_id,
    from: row.source_version,
    to: row.target_version,
  }
  const kind = row.kind
  if (kind === 'tool') {
    const { difference, service } = toolChange(row, proof)
    return { ...common, kind, difference, service }
  }
  if (kind !== 'skill' && kind !== 'soul' && kind !== 'knowledge') throw Failure.invisible()
  for (const target of [false, true]) {
    const key = target ? row.target_id : row.source_id
    const summary = cache.get(key) ?? capabilities.local(a, ref(row, target))
    if (
      !summary.access.bind ||
      summary.capabilityId !== key ||
      summary.definition.digest !== (target ? row.target_digest : row.source_digest)
    )
      throw Failure.invisible()
    cache.set(key, summary)
  }
  const declaration = (version: number) => agents.dependencySkill(a, { id: row.resource_id, version })
  const changed =
    kind === 'skill' && digest(declaration(row.source_version)) !== digest(declaration(row.target_version))
  return { ...common, kind, difference: changed ? 'definition' : 'compatible' }
}

// Change only the proven version. No grant, output field or argument value can be added by an upgrade.
export function replace(a: Db03Actor, row: Option, config: Json, proof: GatewayProof) {
  if (row.kind === 'tool') {
    const tools = config.tools
    if (!isToolSet(tools)) throw conflict()
    const { before, after, difference } = toolChange(row, proof)
    if (difference !== 'compatible') throw conflict()
    const index = tools.findIndex((item) => bindingKey(item) === row.asset_id)
    if (index < 0) throw conflict()
    const old = tools[index]
    if (
      old.installation !== before.tool.installation ||
      old.scope !== space(a) ||
      old.serviceId !== row.reference_id ||
      old.name !== row.resource_id ||
      old.grantRevision !== after.tool.grantRevision ||
      old.routeDigest !== before.tool.routeDigest ||
      old.version !== row.source_ref ||
      old.toolVersion !== row.source_version ||
      old.routeRevision !== before.tool.routeRevision ||
      old.policy.revision !== before.tool.policy.revision ||
      old.policy.action !== before.tool.action
    )
      throw conflict()
    const next = fromService(after.entry, after.tool, old.scope)
    tools[index] = {
      ...next,
      purpose: old.purpose,
      fields: old.fields,
      parameters: old.parameters,
      forbidden: old.forbidden,
      required: old.required,
      policy: { ...next.policy, reviews: old.policy.reviews },
    }
    if (!isToolSet(tools)) throw conflict()
  } else if (row.kind === 'knowledge') {
    if (config.knowledgeRevision !== row.source_version) throw conflict()
    config.knowledgeRevision = row.target_version
  } else {
    const candidates = row.kind === 'soul' ? [config.soul] : list(config, 'skills', 32)
    const pins = candidates
      .map(asObject)
      .filter((pin) => id(pin, 'id') === row.resource_id && positive(pin, 'version') === row.source_version)
    if (pins.length !== 1) throw conflict()
    pins[0].version = row.target_version
  }
  return config
}
