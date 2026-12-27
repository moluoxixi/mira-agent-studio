import {
  asObject,
  bool,
  changed,
  found,
  hash,
  id,
  positive,
  shape,
  type Db03Actor,
  type Json,
  type Row,
} from '../core/public.ts'
import { proved, type Leases } from './leases.ts'
import { RuntimePart, state, type RuntimeService } from './service.ts'
import type { Turns } from './turns.ts'

function deadline(r: Row, expires: number) {
  state(
    expires <= Math.min(r.number('deadline_ms'), r.number('expires_ms')) &&
      expires > Date.now() + 1000 * r.number('reserve_seconds'),
  )
  return expires
}

// Checkpoint candidates are immutable. Only confirmed delivery advances the workspace head.
export class Workspace extends RuntimePart {
  private readonly leases: Leases
  private readonly turns: Turns
  constructor(runtime: RuntimeService, leases: Leases, turns: Turns) {
    super(runtime)
    this.leases = leases
    this.turns = turns
  }

  connect(a: Db03Actor, r: Row, input: Json) {
    shape(input, 'ticket', 'requestId', 'providerReceipt', 'expiresAt')
    state(
      r.text('provider') === 'aliyun' &&
        r.text('state') === 'allocated' &&
        id(input, 'providerReceipt') === r.fields.provider_receipt,
    )
    const previous = deadline(r, positive(input, 'expiresAt'))
    state(r.number('acquired_epoch') > 1 && previous === r.number('expires_ms'))
    changed(
      this.db.update(
        'runtime.connectIntent',
        a.tenant,
        a.space,
        r.text('run_id'),
        id(input, 'requestId'),
        previous,
      ),
    )
    this.leases.observation(r, input, 'connect')
    this.leases.transition(r, 'connecting')
    return { state: 'connecting', deadline: previous }
  }

  mount(a: Db03Actor, r: Row, input: Json) {
    shape(input, 'ticket', 'requestId', 'mountId', 'baseVersion', 'proof', 'expiresAt', 'providerReceipt')
    const reuse = r.number('acquired_epoch') > 1,
      base = r.number('base_version'),
      run = r.text('run_id'),
      mount = id(input, 'mountId')
    const expected = hash(
      run,
      mount,
      r.text('scope_hash'),
      String(base),
      base === 0 ? '' : r.text('digest'),
      String(r.number('issued_writer')),
    )
    state(
      (reuse ? 'connecting' : 'allocated') === r.text('state') &&
        mount === r.text('mount_id') &&
        expected === id(input, 'proof') &&
        input.baseVersion === base &&
        base === r.number('version') &&
        id(input, 'providerReceipt') === r.fields.provider_receipt,
    )
    const t = a.tenant,
      s = a.space,
      expires = deadline(r, positive(input, 'expiresAt'))
    if (reuse) changed(this.db.update('runtime.connected', expires, Date.now(), t, s, run, expires))
    changed(
      this.db.update(
        'runtime.window',
        expires,
        t,
        s,
        r.text('resource_key'),
        r.number('owner_epoch'),
        r.text('instance_id'),
        r.number('rev'),
        expires,
      ),
    )
    changed(this.db.update('runtime.mount', expected, t, s, run, mount))
    changed(this.db.update('runtime.restore', t, s, run, r.text('scope_hash'), expected))
    this.leases.observation(r, input, reuse ? 'reconnected' : 'mounted')
    this.leases.transition(r, 'active')
    return { state: 'active', deadline: expires }
  }

  save(a: Db03Actor, r: Row, input: Json) {
    shape(input, 'ticket', 'requestId', 'checkpoint', 'nativePosition', 'retain', 'quiescent')
    state(r.text('state') === 'finalizing' && r.fields.finish_kind === 'complete' && bool(input, 'quiescent'))
    const ref = asObject(input.checkpoint),
      pos = asObject(input.nativePosition)
    shape(ref, 'id', 'version', 'digest', 'bytes')
    shape(pos, 'engine', 'format', 'threadId', 'offset')
    const hold = bool(input, 'retain')
    if (hold) state(r.text('provider') === 'aliyun' && r.number('idle_seconds') > 0)
    const copy = id(ref, 'id'),
      digest = id(ref, 'digest'),
      thread = id(pos, 'threadId')
    const bytes = positive(ref, 'bytes'),
      offset = positive(pos, 'offset'),
      version = positive(ref, 'version')
    state(
      copy === r.text('candidate_id') &&
        /^[0-9a-f]{64}$/.test(digest) &&
        bytes <= 12 * 1024 * 1024 &&
        r.number('version') === r.number('base_version') &&
        version === r.number('base_version') + 1 &&
        id(pos, 'format') === 'mira-rehearsal-v1' &&
        id(pos, 'engine') === r.text('engine') &&
        (version === 1
          ? offset === 1
          : offset === r.number('native_offset') + 1 && thread === r.text('thread_id')),
    )
    changed(
      this.db.update(
        'runtime.copy',
        a.tenant,
        a.space,
        copy,
        r.text('workspace_id'),
        digest,
        bytes,
        Date.now(),
        r.text('run_id'),
        thread,
        offset,
      ),
    )
    if (!hold) this.leases.retire(a, r, id(input, 'requestId'))
    const next = hold ? 'saved' : 'releasing'
    this.leases.transition(r, next)
    return { state: next, version }
  }

  static holdUntil(now: number, idleSeconds: number, provider: number, proof: number, policy: number) {
    return Math.min(now + 1000 * idleSeconds, provider, proof, policy)
  }

  handback(a: Db03Actor, r: Row, input: Json) {
    shape(input, 'ticket', 'requestId', 'stop', 'detached', 'cleaned', 'channelRevoked', 'providerReceipt')
    state(
      r.text('provider') === 'aliyun' &&
        r.number('idle_seconds') > 0 &&
        r.text('state') === 'saved' &&
        bool(input, 'stop') &&
        bool(input, 'detached') &&
        bool(input, 'cleaned') &&
        bool(input, 'channelRevoked') &&
        id(input, 'providerReceipt') === r.fields.provider_receipt,
    )
    const now = Date.now(),
      until = Workspace.holdUntil(
        now,
        r.number('idle_seconds'),
        r.number('expires_ms'),
        r.number('proof_expires'),
        this.leases.authorizedUntil(a, r.text('resource_key')),
      )
    state(until > now && r.number('expires_ms') > now + 1000 * r.number('reserve_seconds'))
    changed(
      this.db.update(
        'runtime.handback',
        until,
        a.tenant,
        a.space,
        r.text('resource_key'),
        r.number('owner_epoch'),
        r.text('instance_id'),
        r.number('rev'),
      ),
    )
    this.leases.observation(r, input, 'handback')
    this.turns.complete(a, r)
    this.leases.close(a, r, 'detached')
    return { state: 'done', holdUntil: until, ownerEpoch: r.number('owner_epoch') + 1 }
  }

  release(a: Db03Actor, r: Row, input: Json) {
    state(r.text('state') === 'releasing')
    if ('dispatch' in input) {
      shape(input, 'ticket', 'requestId', 'dispatch')
      state(r.text('provider') === 'aliyun' && bool(input, 'dispatch'))
      const key = r.text('resource_key')
      const intent = found(this.db.one('runtime.owned', a.tenant, a.space, key))
      state(
        intent.text('owner_kind') === 'cleaning' &&
          a.actor === intent.fields.cleaner &&
          r.text('instance_id') === intent.fields.holder_id &&
          intent.fields.confirmed_ms == null,
      )
      const first = intent.fields.dispatched_ms == null
      if (first)
        changed(
          this.db.update(
            'runtime.dispatchCleanup',
            Date.now(),
            a.tenant,
            a.space,
            key,
            r.number('owner_epoch'),
            a.actor,
            intent.text('cleanup_request'),
          ),
        )
      return { state: 'releasing', maySend: first }
    }
    shape(input, 'ticket', 'requestId', 'stop', 'detached', 'terminated', 'cleaned', 'providerReceipt')
    proved(r, input)
    const delivered = r.fields.finish_kind === 'complete'
    if (delivered) this.turns.complete(a, r)
    this.leases.free(a, r)
    this.leases.close(a, r, delivered ? 'released' : 'aborted')
    return { state: delivered ? 'done' : 'aborted' }
  }
}
