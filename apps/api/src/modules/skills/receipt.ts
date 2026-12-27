import { skillsQueries } from './repository.generated.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Action, Space } from '@mira/domain/types'
import { required, text, fingerprint } from '@mira/runner/guards'
import { resources } from '../skills/skills.ts'
export function consumeReceipt(store: Workspace, team: Space, user: string, input: Action) {
  const { op } = input
  let origin: string | undefined
  if (op === 'skill.save' && input.receipt) {
    const proof = required(
      skillsQueries(store.db).getSkillReceiptsHashOriginByIdUserTeam({
        id: text(input.receipt),
        user,
        team: team.id,
        expires: Date.now(),
      }),
      '来源凭证已过期，请重新导入',
    )
    const hash = fingerprint([
      text(input.slug),
      text(input.description, 1024),
      text(input.content, 8000),
      resources(input.files),
      ...(input.packageFiles?.length ? [input.packageFiles] : []),
      ...(input.manifest ? [input.manifest] : []),
    ])
    const [content, manifest] = String(proof.hash).split(':')
    const expected = input.manifest && manifest ? manifest : content
    origin = String(proof.origin) + (expected === hash ? '' : ' · 已修改')
    skillsQueries(store.db).removeSkillReceiptsById({ id: input.receipt })
  }

  return origin
}
