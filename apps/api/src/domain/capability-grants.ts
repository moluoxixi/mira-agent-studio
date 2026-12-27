import type { Service } from '@mira/contracts/mcp'
import { check, definition } from './core.ts'

function bump(s: Service, id: string) {
  s.grantsRev ??= {}
  s.grantsRev[id] = (s.grantsRev[id] || 0) + 1
}
export function updateGrants(s: Service, allowed: string[], enable: boolean, approval?: boolean) {
  for (const c of s.capabilities)
    if (
      s.allowed.includes(c.id) !== allowed.includes(c.id) ||
      enable !== s.enabled ||
      !!approval !== !!s.approval
    )
      bump(s, c.id)
  s.enabled = enable
  s.approval = approval
  s.allowed = allowed
}
export function refreshCapabilities(old: Service, found: Service) {
  const granted = new Set(old.allowed)
  const matched = new Set<string>()
  const next = found.capabilities.map((c) => {
    const candidates = old.capabilities.filter(
      (p) => p.id === c.id || (p.kind === 'tool' && c.kind === 'tool' && p.name === c.name),
    )
    const prior = candidates.length === 1 ? candidates[0] : undefined
    const hash = definition(c)
    if (!prior) return { ...c, definition: hash }
    check(!matched.has(prior.id), '发现重复标识，请重新核对目录')
    matched.add(prior.id)
    if (hash !== definition(prior)) {
      granted.delete(prior.id)
      bump(old, prior.id)
      ;(old.removedCaps ??= []).push({
        id: prior.id,
        at: Date.now(),
        definition: definition(prior),
        name: prior.name,
      })
    }
    // Existing installations retain their original binding key. The canonical ID is
    // independently recoverable from the registered name at the transport boundary.
    return {
      ...c,
      id: prior.id,
      definition: hash,
      revision: (prior.revision || 0) + Number(hash !== definition(prior)),
      previousIds: prior.id === c.id ? prior.previousIds : [...new Set([...(prior.previousIds || []), c.id])],
    }
  })
  for (const prior of old.capabilities)
    if (!matched.has(prior.id)) {
      granted.delete(prior.id)
      bump(old, prior.id)
      ;(old.removedCaps ??= []).push({
        id: prior.id,
        at: Date.now(),
        definition: definition(prior),
        name: prior.name,
      })
    }
  old.allowed = old.allowed.filter((id) => granted.has(id) && matched.has(id))
  old.capabilities = next
}
