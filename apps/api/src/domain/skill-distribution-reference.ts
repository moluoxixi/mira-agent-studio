import type { Skill, SkillVersion } from '@mira/contracts/skills'
import { allow } from '@mira/runner/guards'

// Resolvers never serialize with a Skill. Each read rechecks even a stale Space.
export const sources = new WeakMap<Skill, Map<number, () => SkillVersion>>()

export function distributedSkillVersion(s: Skill, version: SkillVersion): SkillVersion {
  if (s.distribution?.mode !== 'reference') return version
  const read = sources.get(s)?.get(version.v)
  allow(read, '受控引用授权失效，请刷新后重新绑定')
  return read()
}
