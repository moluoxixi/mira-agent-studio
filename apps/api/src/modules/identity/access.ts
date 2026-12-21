import { newEnforcer, newModelFromString, StringAdapter } from 'casbin'
import type { Member } from '@mira/contracts/identity'

// Only verified membership and server-resolved resource scope reach the policy.
// Rules are deployment code. Agent prompts, MCP results and browsers cannot edit them.
const model = newModelFromString(`
[request_definition]
r = role, domain, resourceDomain, obj, act, visible
[policy_definition]
p = role, obj, act
[role_definition]
g = _, _
[policy_effect]
e = some(where (p.eft == allow))
[matchers]
m = r.domain == r.resourceDomain && r.visible == true && g(r.role, p.role) && r.obj == p.obj && r.act == p.act
`)
const policy = await newEnforcer(
  model,
  new StringAdapter(
    [
      'g, owner, publisher',
      'g, publisher, editor',
      'g, editor, member',
      'p, member, agent, run',
      'p, editor, agent, draft',
      'p, editor, workspace, edit',
      'p, publisher, agent, publish',
      'p, publisher, job, approve',
      'p, owner, workspace, administer',
      'p, owner, connector, manage',
    ].join('\n'),
  ),
)
export function permitted(
  member: Member,
  domain: string,
  resource: 'agent' | 'job' | 'workspace' | 'connector',
  action: 'run' | 'draft' | 'edit' | 'publish' | 'approve' | 'administer' | 'manage',
  visible = true,
  resourceDomain = domain,
) {
  return policy.enforceSync(member.role, domain, resourceDomain, resource, action, visible)
}
