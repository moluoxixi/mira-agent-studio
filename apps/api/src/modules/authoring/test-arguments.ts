import { isEditor, type Action } from '@mira/domain/types'
import { allow, check, credential, required } from '../../domain/core.ts'
import { fetchContext, validateOperation } from '../mcp/public.ts'
import { assertActive } from '../operation-policy/public.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'

// No live business traffic from the editor. For a real tool this endpoint
// returns only the request projection, without URL, headers or credentials.
export async function previewTool(
  store: Workspace,
  user: string,
  x: Action,
  signal: AbortSignal,
  valid: () => boolean,
) {
  function resolve() {
    allow(valid())
    const { team, me } = store.space(user, x.team)
    allow(isEditor(me.role))
    const s = required(team.services.find((s) => s.id === x.id))
    check(s.at === x.at, '工具已发生变化，请重新打开', 409)
    const cap = required(s.capabilities.find((c) => c.kind === 'tool' && c.id === x.cap))
    assertActive(team, undefined, user, s, cap.id)
    check(!credential.test(JSON.stringify(x.args || {})), '请移除测试参数中的访问凭据')
    validateOperation(cap, x.args)
    return { s, cap, team }
  }
  const { s, cap, team } = resolve()
  if (s.type === 'sample' && s.enabled && s.allowed.includes(cap.id) && cap.readOnly) {
    const result = await fetchContext(
      team.id,
      s,
      [cap],
      { service: s.id, cap: cap.id, args: x.args },
      signal,
      resolve,
    )
    resolve()
    return { mode: 'sample', result: result[0].text }
  }
  const fields = s.api
    ? Object.fromEntries(
        s.api.spec.inputs.filter((f) => Object.hasOwn(x.args, f.name)).map((f) => [f.field, x.args[f.name]]),
      )
    : x.args
  return { mode: 'preview', result: JSON.stringify({ tool: cap.name, parameters: fields }, null, 2) }
}
