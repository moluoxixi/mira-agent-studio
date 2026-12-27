import { z } from 'zod'
import { ensure, key, secret, sha } from '../../shared/src/authority.ts'
import type { onboardingQueries } from './onboarding-repository.generated.ts'
import type { CheckedTool } from './onboarding-tools.ts'

type Store = ReturnType<typeof onboardingQueries>
type Scope = { tenant: string; installation: string; space: string }
type Event = { serviceId: string; version: number; digest: string; state: 'published' | 'retired' }

function origin(store: Store, scope: Scope) {
  const old = store.origin(scope)
  if (old) return old.source_epoch
  const sourceEpoch = secret()
  ensure(store.addOrigin({ ...scope, sourceEpoch }).changes === 1, 409)
  return sourceEpoch
}

// Call only inside the service publication/retirement transaction. A directory
// consumer can detect a reset or a gap but cannot publish authority back into G.
export function emitServiceEvent(store: Store, scope: Scope, receipt: Event) {
  const { serviceId, version, digest, state } = receipt
  const row = store.opened({ tenant: scope.tenant, serviceId, version })
  ensure(
    row &&
      row.installation === scope.installation &&
      row.space === scope.space &&
      row.definition_digest === digest &&
      sha(row.definition) === digest &&
      (row.retired_ms !== null) === (state === 'retired'),
    409,
  )
  const service = JSON.parse(row.definition) as { tools: CheckedTool[] }
  const tools = service.tools.map(({ name, title, toolVersion, definitionDigest }) => ({
    name,
    title,
    toolVersion,
    definitionDigest,
  }))
  const sourceEpoch = origin(store, scope)
  const sequence = (store.lastEvent({ sourceEpoch })?.sequence ?? 0) + 1
  ensure(
    store.addEvent({
      sourceEpoch,
      sequence,
      eventId: secret(),
      serviceId,
      version,
      state,
      digest,
      tools: JSON.stringify(tools),
      occurredAt: Date.now(),
    }).changes === 1,
    409,
  )
}

export function serviceEvents(store: Store, scope: Scope, raw: unknown) {
  const input = z.strictObject({ sourceEpoch: key.optional(), after: z.int().nonnegative() }).parse(raw)
  const sourceEpoch = origin(store, scope)
  ensure(input.sourceEpoch === sourceEpoch || (!input.sourceEpoch && !input.after), 409, 'source_changed')
  const rows = store.eventsAfter({ sourceEpoch, after: input.after })
  const events = rows.slice(0, 50).map((row, index) => {
    ensure(row.sequence === input.after + index + 1, 409, 'source_gap')
    return {
      ...scope,
      eventId: row.event_id,
      sourceEpoch,
      sequence: row.sequence,
      serviceId: row.service_id,
      version: row.version,
      digest: row.digest,
      state: row.state,
      occurredAt: row.occurred_at,
      tools: JSON.parse(row.tools),
    }
  })
  ensure(
    events.length || input.after === (store.lastEvent({ sourceEpoch })?.sequence ?? 0),
    409,
    'source_gap',
  )
  return { sourceEpoch, events, more: rows.length > 50 }
}
