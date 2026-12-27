import { isBrief, type AgentBrief } from '@mira/contracts/agent-brief'
import { isToolSet } from '@mira/contracts/tool-binding'
import type { Db03Access } from '../access/public.ts'
import { plain } from '../content/public.ts'
import { Failure, space, type Db03Actor, type Database, type Json } from '../core/public.ts'

const restricted = () => new Failure(409, 'CREATION_RESTRICTION')
export function validateBrief(config: Json, complete: boolean) {
  if (!('brief' in config)) return
  const { brief, tools } = config
  if (!isBrief(brief) || !isToolSet(tools)) throw Failure.invalid()
  plain(brief.instructions, 2000)
  plain(brief.forbidden, 1024)
  brief.questions.forEach((question) => plain(question, 300))
  if (tools.some((tool) => brief.restrictions.includes(tool.policy.action))) throw restricted()
  if (complete && (brief.questions.length || brief.schedule !== 'manual'))
    throw new Failure(409, 'CREATION_REVIEW_REQUIRED')
}
export function protectBrief(config: Json, previous: unknown, trusted: boolean) {
  const current = config.brief as AgentBrief | undefined
  if (!isBrief(previous)) {
    if (current && !trusted) throw restricted()
    return
  }
  if (
    !current ||
    previous.restrictions.some((action) => !current.restrictions.includes(action)) ||
    previous.forbidden.split('\n').some((line) => line && !current.forbidden.split('\n').includes(line)) ||
    (!trusted &&
      (previous.source.batch !== current.source.batch ||
        previous.source.creationId !== current.source.creationId ||
        previous.forbidden !== current.forbidden))
  )
    throw restricted()
}
export function checkRecipient(db: Database, access: Db03Access, a: Db03Actor, config: Json) {
  if (!isBrief(config.brief) || !config.brief.recipient) return
  access.require(a, 'spaces.members')
  const { actor: memberId, epoch } = config.brief.recipient
  const scope = { tenantId: a.tenant, memberId }
  if (
    !access.knownHuman(a.tenant, memberId) ||
    db.access.accessCurrent(scope)?.node !== 0 ||
    db.access.accessSpace({ ...scope, spaceId: space(a), validUntil: Date.now() })?.membership_epoch !== epoch
  )
    throw Failure.forbidden()
}
