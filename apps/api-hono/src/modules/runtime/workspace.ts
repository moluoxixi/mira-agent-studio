import type { Views } from '../core/public.ts'
import {
  asObject,
  bool,
  changed,
  found,
  hash,
  id,
  positive,
  requiredColumn,
  shape,
  space,
  type Actor,
  type Json,
} from '../core/public.ts'
import { proved, type Leases } from './leases.ts'
import { RuntimePart, state, type RuntimeService } from './service.ts'
import { RuntimeStore } from './store.generated.ts'
import type { Turns } from './turns.ts'

function deadline(r: Views['RuntimeActiveView'], expires: number) {
  state(expires <= Math.min(r.deadline_ms, r.expires_ms) && expires > Date.now() + 1000 * r.reserve_seconds)
  return expires
}

// Checkpoint candidates are immutable. Only confirmed delivery advances the workspace head.
export class Workspace extends RuntimePart {
  readonly #runtimeStore = new RuntimeStore(this.db)
  private readonly leases: Leases
  private readonly turns: Turns
  constructor(runtime: RuntimeService, leases: Leases, turns: Turns) {
    super(runtime)
    this.leases = leases
    this.turns = turns
  }

  connect(a: Actor, r: Views['RuntimeActiveView'], input: Json) {
    shape(input, 'ticket', 'requestId', 'providerReceipt', 'expiresAt')
    state(
      r.provider === 'aliyun' &&
        r.state === 'allocated' &&
        id(input, 'providerReceipt') === r.provider_receipt,
    )
    const previous = deadline(r, positive(input, 'expiresAt'))
    state(r.acquired_epoch > 1 && previous === r.expires_ms)
    changed(
      this.#runtimeStore.runtimeConnectIntent({
        tenantId: a.tenant,
        spaceId: space(a),
        runId: r.run_id,
        requestId: id(input, 'requestId'),
        oldExpiry: previous,
      }),
    )
    this.leases.observation(r, input, 'connect')
    this.leases.transition(r, 'connecting')
    return { state: 'connecting', deadline: previous }
  }

  mount(a: Actor, r: Views['RuntimeActiveView'], input: Json) {
    shape(input, 'ticket', 'requestId', 'mountId', 'baseVersion', 'proof', 'expiresAt', 'providerReceipt')
    const reuse = r.acquired_epoch > 1,
      base = r.base_version,
      run = r.run_id,
      mount = id(input, 'mountId')
    const expected = hash(
      run,
      mount,
      r.scope_hash,
      String(base),
      requiredColumn(base === 0 ? '' : r.digest),
      String(r.issued_writer),
    )
    state(
      (reuse ? 'connecting' : 'allocated') === r.state &&
        mount === r.mount_id &&
        expected === id(input, 'proof') &&
        input.baseVersion === base &&
        base === r.version &&
        id(input, 'providerReceipt') === r.provider_receipt,
    )
    const t = a.tenant,
      s = space(a),
      expires = deadline(r, positive(input, 'expiresAt'))
    if (reuse)
      changed(
        this.#runtimeStore.runtimeConnected({
          newExpiry: expires,
          connectedMs: Date.now(),
          tenantId: t,
          spaceId: s,
          runId: run,
          oldExpiry: expires,
        }),
      )
    changed(
      this.#runtimeStore.runtimeWindow({
        expiresMs: expires,
        tenantId: t,
        spaceId: s,
        resourceKey: r.resource_key,
        ownerEpoch: r.owner_epoch,
        holderId: r.instance_id,
        rev: r.rev,
        previousExpiresMs: expires,
      }),
    )
    changed(
      this.#runtimeStore.runtimeMount({
        proof: expected,
        tenantId: t,
        spaceId: s,
        runId: run,
        mountId: mount,
      }),
    )
    changed(
      this.#runtimeStore.runtimeRestore({
        tenantId: t,
        spaceId: s,
        runId: run,
        scopeHash: r.scope_hash,
        proofHash: expected,
      }),
    )
    this.leases.observation(r, input, reuse ? 'reconnected' : 'mounted')
    this.leases.transition(r, 'active')
    return { state: 'active', deadline: expires }
  }

  save(a: Actor, r: Views['RuntimeActiveView'], input: Json) {
    shape(input, 'ticket', 'requestId', 'checkpoint', 'nativePosition', 'retain', 'quiescent')
    state(r.state === 'finalizing' && r.finish_kind === 'complete' && bool(input, 'quiescent'))
    const ref = asObject(input.checkpoint),
      pos = asObject(input.nativePosition)
    shape(ref, 'id', 'version', 'digest', 'bytes')
    shape(pos, 'engine', 'format', 'threadId', 'offset')
    const hold = bool(input, 'retain')
    if (hold) state(r.provider === 'aliyun' && r.idle_seconds > 0)
    const copy = id(ref, 'id'),
      digest = id(ref, 'digest'),
      thread = id(pos, 'threadId')
    const bytes = positive(ref, 'bytes'),
      offset = positive(pos, 'offset'),
      version = positive(ref, 'version')
    state(
      copy === r.candidate_id &&
        /^[0-9a-f]{64}$/.test(digest) &&
        bytes <= 12 * 1024 * 1024 &&
        r.version === r.base_version &&
        version === r.base_version + 1 &&
        id(pos, 'format') === 'mira-rehearsal-v1' &&
        id(pos, 'engine') === r.engine &&
        (version === 1
          ? offset === 1
          : offset === requiredColumn(r.native_offset) + 1 && thread === r.thread_id),
    )
    changed(
      this.#runtimeStore.runtimeCopy({
        tenantId: a.tenant,
        spaceId: space(a),
        copyId: copy,
        workspaceId: r.workspace_id,
        digest,
        sizeBytes: bytes,
        confirmedMs: Date.now(),
        runId: r.run_id,
        threadId: thread,
        nativeOffset: offset,
      }),
    )
    if (!hold) this.leases.retire(a, r, id(input, 'requestId'))
    const next = hold ? 'saved' : 'releasing'
    this.leases.transition(r, next)
    return { state: next, version }
  }

  static holdUntil(now: number, idleSeconds: number, provider: number, proof: number, policy: number) {
    return Math.min(now + 1000 * idleSeconds, provider, proof, policy)
  }

  handback(a: Actor, r: Views['RuntimeActiveView'], input: Json) {
    shape(input, 'ticket', 'requestId', 'stop', 'detached', 'cleaned', 'channelRevoked', 'providerReceipt')
    state(
      r.provider === 'aliyun' &&
        r.idle_seconds > 0 &&
        r.state === 'saved' &&
        bool(input, 'stop') &&
        bool(input, 'detached') &&
        bool(input, 'cleaned') &&
        bool(input, 'channelRevoked') &&
        id(input, 'providerReceipt') === r.provider_receipt,
    )
    const now = Date.now(),
      until = Workspace.holdUntil(
        now,
        r.idle_seconds,
        r.expires_ms,
        r.proof_expires,
        this.leases.authorizedUntil(a, r.resource_key),
      )
    state(until > now && r.expires_ms > now + 1000 * r.reserve_seconds)
    changed(
      this.#runtimeStore.runtimeHandback({
        holdUntilMs: until,
        tenantId: a.tenant,
        spaceId: space(a),
        resourceKey: r.resource_key,
        ownerEpoch: r.owner_epoch,
        holderId: r.instance_id,
        rev: r.rev,
      }),
    )
    this.leases.observation(r, input, 'handback')
    this.turns.complete(a, r)
    this.leases.close(a, r, 'detached')
    return { state: 'done', holdUntil: until, ownerEpoch: r.owner_epoch + 1 }
  }

  release(a: Actor, r: Views['RuntimeActiveView'], input: Json) {
    state(r.state === 'releasing')
    if ('dispatch' in input) {
      shape(input, 'ticket', 'requestId', 'dispatch')
      state(r.provider === 'aliyun' && bool(input, 'dispatch'))
      const key = r.resource_key
      const intent = found(
        this.#runtimeStore.runtimeOwned({ tenantId: a.tenant, spaceId: space(a), resourceKey: key }),
      )
      state(
        intent.owner_kind === 'cleaning' &&
          a.actor === intent.cleaner &&
          r.instance_id === intent.holder_id &&
          intent.confirmed_ms == null,
      )
      const first = intent.dispatched_ms == null
      if (first)
        changed(
          this.#runtimeStore.runtimeDispatchCleanup({
            dispatchedMs: Date.now(),
            tenantId: a.tenant,
            spaceId: space(a),
            resourceKey: key,
            ownerEpoch: r.owner_epoch,
            holder: a.actor,
            requestId: requiredColumn(intent.cleanup_request),
          }),
        )
      return { state: 'releasing', maySend: first }
    }
    shape(input, 'ticket', 'requestId', 'stop', 'detached', 'terminated', 'cleaned', 'providerReceipt')
    proved(r, input)
    const delivered = r.finish_kind === 'complete'
    if (delivered) this.turns.complete(a, r)
    this.leases.free(a, r)
    this.leases.close(a, r, delivered ? 'released' : 'aborted')
    return { state: delivered ? 'done' : 'aborted' }
  }
}
