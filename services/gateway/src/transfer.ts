import { gatewayQueries } from './repository.generated.ts'
import { installHandovers } from './schema.ts'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { FencedDatabase, ensure, id, readPrivate, seconds, secret, sha } from '../../shared/src/authority.ts'
import { type Config, config } from './config.ts'
import { closeWaiting } from './first-cleanup.ts'
import { Journal, registrationDigest } from './journal.ts'
import { checkTarget } from './capabilities.ts'
import { discover, validateMcp } from './provider.ts'

// An offline, deliberately narrow handover for a standalone OAuth gateway.
// Stable account and application numbers survive. The new issuer never inherits
// browser sessions, MCP sessions, default consent, tickets or cached authority.
const decisions = z.enum(['activate', 'abort'])
type Decision = z.infer<typeof decisions>
const attestation = z.strictObject({ id, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) })
const signed = z.tuple([attestation, attestation])
function keys(c: Config) {
  ensure(c.transferKeys && c.transferKeys[0].id !== c.transferKeys[1].id, 403, 'two_reviewers_required')
  const publicKeys = c.transferKeys.map((k) => {
    ensure(k.publicKey.startsWith('-----BEGIN PUBLIC KEY-----'), 403)
    const pub = createPublicKey(k.publicKey)
    ensure(pub.asymmetricKeyType === 'ed25519', 403)
    return { id: k.id, pub }
  })
  ensure(!publicKeys[0].pub.equals(publicKeys[1].pub), 403, 'two_reviewers_required')
  return publicKeys
}
function bindings(before: Config, after: Config) {
  keys(before)
  ensure(
    before.issuer !== after.issuer &&
      before.installations.length === 0 &&
      !before.remoteStock &&
      !before.sharedVault?.rotateReads &&
      !after.sharedVault?.rotateReads &&
      !before.dpop &&
      !after.dpop &&
      !before.existing &&
      !before.exchange &&
      !before.enterprise,
    409,
    'unsupported_handover',
  )
  // Only issuer-specific identities, proof keys, and the service secrets can
  // change. In particular, the receiver, scope, quota, and reviewers stay fixed.
  const immutable = (c: Config) =>
    JSON.stringify({
      ...c,
      issuer: undefined,
      subjects: undefined,
      eventsKey: !!c.eventsKey,
      login: c.login.id,
      downstream: c.downstream.id,
      screen: c.screen?.id,
      reconciler: c.reconciler?.id,
      applications: c.applications.map((a) => ({ ...a, id: undefined, intentKey: !!a.intentKey })),
    })
  ensure(immutable(before) === immutable(after), 409, 'registration_mismatch')
  ensure(!before.eventsKey || after.eventsKey !== before.eventsKey, 409, 'rotate_event_key')
  const secretSet = (c: Config) =>
    [c.login, c.downstream, c.screen, c.reconciler].flatMap((client) => (client ? [client.secret] : []))
  const oldSecrets = new Set(secretSet(before))
  const newSecrets = secretSet(after)
  ensure(
    new Set(newSecrets).size === newSecrets.length && newSecrets.every((s) => !oldSecrets.has(s)),
    409,
    'rotate_clients',
  )
  const subjectIds = new Set(before.subjects.map((x) => x.actor))
  ensure(
    before.subjects.length === subjectIds.size &&
      after.subjects.length === subjectIds.size &&
      new Set(after.subjects.map((x) => x.actor)).size === subjectIds.size,
    409,
    'ambiguous_mapping',
  )
  function reconcile<T extends { actor: string }>(a: T[], b: T[], name: (x: T) => string) {
    return a.map((old) => {
      const next = b.find((x) => x.actor === old.actor)
      ensure(next && !a.some((x) => x.actor !== old.actor && name(x) === name(next)), 409, 'mapping_changed')
      return { actor: old.actor, before: name(old), after: name(next) }
    })
  }
  const subjects = reconcile(before.subjects, after.subjects, (x) => x.sub)
  const applications = reconcile(before.applications, after.applications, (x) => x.id)
  for (const old of before.applications) {
    if (!old.intentKey) continue
    const next = after.applications.find((app) => app.actor === old.actor)!
    const key = createPublicKey(next.intentKey!)
    ensure(
      key.asymmetricKeyType === 'ed25519' && !key.equals(createPublicKey(old.intentKey)),
      409,
      'rotate_intent_key',
    )
  }
  return { subjects, applications }
}
function ledger(j: FencedDatabase) {
  const orderHash = createHash('sha256')
  let operations = 0
  for (const o of gatewayQueries(j.db).scanOrders({})) {
    orderHash.update(JSON.stringify(o) + '\n')
    operations++
  }
  const p = gatewayQueries(j.db).getPoliciesVersionDigestByApprover({})
  const tools = gatewayQueries(j.db).getToolRevisionsVersionDigestByApprover({})
  const high = gatewayQueries(j.db).getAuthorityN({})!.n
  return { operations, orderDigest: orderHash.digest('base64url'), policy: p, tools, sequence: high }
}
export function freeze(current: unknown, target: unknown, reference: string) {
  const before = config(current),
    after = config(target)
  const accounts = bindings(before, after)
  const j = new Journal(before)
  try {
    return j.write(() => {
      installHandovers(j.db)
      ensure(
        !gatewayQueries(j.db).hasHandoversByPreviousDecision({ previous: after.issuer }),
        409,
        'retired_issuer',
      )
      ensure(!gatewayQueries(j.db).getFreeze({ expires: seconds() }), 409, 'handover_not_drained')
      ensure(!gatewayQueries(j.db).hasAuthority({}), 409, 'unresolved_revocation')
      j.active()
      const plan = {
        id: secret(),
        tenant: before.tenant,
        resource: before.resource,
        reference: id.parse(reference),
        previous: before.issuer,
        successor: after.issuer,
        from: registrationDigest(before),
        to: registrationDigest(after),
        ...accounts,
        ...ledger(j),
        frozenAt: seconds(),
      }
      gatewayQueries(j.db).addHandovers({
        id: plan.id,
        previous: before.issuer,
        successor: after.issuer,
        plan: JSON.stringify(plan),
      })
      ensure(
        gatewayQueries(j.db).updateRegistrationDigestByDigest({
          digest: 'frozen:' + plan.id,
          from: plan.from,
        }).changes === 1,
        409,
      )
      j.audit('issuer_frozen', plan.id, plan.reference)
      return plan
    })
  } finally {
    j.db.close()
  }
}
type Plan = ReturnType<typeof freeze>
export function statement(plan: Plan, decision: Decision) {
  return 'mira-gateway-issuer-v1\n' + decisions.parse(decision) + '\n' + sha(JSON.stringify(plan)) + '\n'
}
function pending(j: FencedDatabase, c: Config, next: Config) {
  const row = gatewayQueries(j.db).getHandoversPlanByDecisionTenant({ tenant: c.tenant })
  ensure(row, 409, 'no_pending_handover')
  const plan = JSON.parse(String(row.plan)) as Plan
  ensure(plan.from === registrationDigest(c) && plan.to === registrationDigest(next), 409, 'stale_plan')
  return plan
}
function open(c: Config) {
  return new FencedDatabase(join(c.folder, 'gateway.sqlite'), c.guard, false)
}
export async function finish(current: unknown, target: unknown, action: Decision, signatures: unknown) {
  const c = config(current),
    next = config(target)
  bindings(c, next)
  const j = open(c)
  try {
    const approvals = signed.parse(signatures)
    const plan = pending(j, c, next)
    const text = Buffer.from(statement(plan, action))
    for (const key of keys(c)) {
      const a = approvals.find((x) => x.id === key.id)
      ensure(
        a && verify(null, text, key.pub, Buffer.from(a.signature, 'base64url')),
        403,
        'invalid_attestation',
      )
    }
    // Never reopen even the previous writer against a receiver that still
    // points at another authority.
    const destination = action === 'activate' ? next : c
    await validateMcp(await discover(destination.issuer))
    ensure((await checkTarget(destination)).warehouse, 409, 'target_unverified')
    j.write(() => {
      ensure(JSON.stringify(pending(j, c, next)) === JSON.stringify(plan), 409, 'stale_plan')
      ensure(JSON.stringify({ ...plan, ...ledger(j) }) === JSON.stringify(plan), 409, 'ledger_changed')
      if (action === 'activate') {
        ensure(plan.frozenAt <= seconds() && plan.frozenAt + 3600 > seconds(), 409, 'approval_expired')
        gatewayQueries(j.db).addPreviousAuthority({ handover: plan.id })
        // Keep the old authority's deduplication history. Only the new, active
        // issuer can use the live namespace. Warehouse notifications stay live.
        gatewayQueries(j.db).updateEventsId({ id: plan.id })
        closeWaiting(j.db, 'issuer_transfer')
        gatewayQueries(j.db).removeAuthorityBySequence({})
        gatewayQueries(j.db).removeSessionsByIdForFinish({})
        gatewayQueries(j.db).updateCallsStateByState({})
      }
      gatewayQueries(j.db).updateHandoversDecisionFinishedById({
        decision: action,
        finished: seconds(),
        proof: JSON.stringify(approvals.map((a) => ({ id: a.id, digest: sha(a.signature) }))),
        id: plan.id,
      })
      gatewayQueries(j.db).addAuditForFinish({
        at: Date.now(),
        kind: 'issuer_' + action,
        correlation: plan.id,
        detail: plan.reference,
      })
      ensure(
        gatewayQueries(j.db).updateRegistrationDigestByDigestForFinish({
          digest: action === 'activate' ? plan.to : plan.from,
          previousDigest: 'frozen:' + plan.id,
        }).changes === 1,
        409,
      )
    })
  } finally {
    j.db.close()
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.umask(0o077)
  const [cmd, from, to, file] = process.argv.slice(2)
  const current = config(readPrivate(from)),
    next = config(readPrivate(to))
  if (cmd === 'freeze' || cmd === 'inspect') {
    const j = cmd === 'inspect' ? open(current) : undefined
    try {
      const plan = j ? pending(j, current, next) : freeze(current, next, file)
      process.stdout.write(
        JSON.stringify(
          { plan, activate: statement(plan, 'activate'), abort: statement(plan, 'abort') },
          null,
          2,
        ) + '\n',
      )
    } finally {
      j?.db.close()
    }
  } else await finish(current, next, decisions.parse(cmd), readPrivate(file))
}
