import {
  isGeneratedPath,
  isSkillDraftPin,
  type SkillDraftPin,
  type SkillFileSuggestion,
} from '@mira/contracts/creation'
import { isSkillRequirements, skillRequirementsFile } from '@mira/contracts/skills'
import { importSkill } from '@mira/domain/skill'
import { skillIssues } from '@mira/domain/skill-requirements'
import { plain, type Db03Content } from '../content/public.ts'
import {
  Failure,
  asObject,
  conflict,
  digest,
  found,
  list,
  only,
  parseObject,
  positive,
  shape,
  string,
  text,
  type Json,
} from '../core/public.ts'

export type SkillState = {
  skillDraft?: SkillDraftPin
  skillStamp?: Record<string, string>
  preserved?: string[]
  skipped?: string[]
}

export type SkillBase = ReturnType<Db03Content['skillDraft']>
const main = 'SKILL.md'
export const skillInstruction =
  '仅返回技能提案 JSON，可含 manifest（含 name 和 description 的 SKILL.md 全文）、requirements（schemaVersion=1、vocabularyRevision=1、confirmed=false、items 数组）、files 数组。文件项为 {name,text}、{name,remove:true} 或 {name,from}，仅限 references、assets、examples、tests 下的 md、txt、csv。写明参考、示例、正常和缺失输入的合成用例及禁止动作，不生成执行命令或外部链接。\n'
export function pinSkill(input: Json): SkillDraftPin {
  if (!isSkillDraftPin(input.skillDraft)) throw Failure.invalid()
  return { ...input.skillDraft }
}
function tree(base: SkillBase) {
  const map = new Map<string, unknown>([
    [main, base.document.manifest],
    [skillRequirementsFile, base.document.requirements],
  ])
  for (const value of list(base.document, 'files', 64)) {
    const file = asObject(value)
    map.set(string(file, 'name'), file)
  }
  return map
}
export function outdatedSkill(base: SkillBase, pin: SkillDraftPin) {
  return base.revision !== pin.revision || base.digest !== pin.digest || base.document.state !== 'draft'
}
export function rememberSkill(state: SkillState, base: SkillBase, changed: string[] = []) {
  const current = Object.fromEntries([...tree(base)].map(([path, value]) => [path, digest(value)]))
  const protectedPaths = new Set([...(state.preserved ?? []), ...changed])
  if (state.skillStamp && !changed.length) {
    for (const path of new Set([...Object.keys(state.skillStamp), ...Object.keys(current)])) {
      if (state.skillStamp[path] !== current[path]) protectedPaths.add(path)
    }
  }
  if (protectedPaths.size > 256) throw conflict()
  state.preserved = [...protectedPaths]
  state.skillStamp = current
  state.skillDraft = { id: base.id, revision: base.revision, digest: base.digest }
}
function safe(value: string, limit: number) {
  plain(value, limit)
  if (
    /(?:https?|ftp|file|javascript|data):|<\/?(?:script|iframe|object|embed)\b|\$\(|(?:^|\n)\s*(?:#!|(?:curl|wget|sudo|bash|powershell|sh)\s+)|(?:```|~~~)\s*(?:shell|bash|sh|powershell)\b/i.test(
      value,
    )
  )
    throw Failure.invalid()
  return value
}
export function fileSuggestions(answer: string, state: SkillState, base: SkillBase) {
  const data = parseObject(answer)
  only(data, 'manifest', 'files', 'requirements')
  const old = tree(base),
    seen = new Set<string>(),
    blocked = new Set([...(state.preserved ?? []), ...(state.skipped ?? [])])
  const changes: SkillFileSuggestion[] = []
  const take = (path: string) => {
    if (seen.has(path)) throw Failure.invalid()
    seen.add(path)
    return !blocked.has(path)
  }
  if ('manifest' in data) {
    const value = safe(text(data, 'manifest', 65536), 65536)
    try {
      importSkill(value)
    } catch {
      throw Failure.invalid()
    }
    if (take(main) && old.get(main) !== value)
      changes.push({ path: main, action: 'replace', text: value, beforeDigest: digest(old.get(main)) })
  }
  if ('requirements' in data) {
    const value = data.requirements
    safe(JSON.stringify(value), 32768)
    if (!isSkillRequirements(value) || value.confirmed || skillIssues({ ...value, confirmed: true }).length)
      throw Failure.invalid()
    const beforeDigest = digest(old.get(skillRequirementsFile))
    if (take(skillRequirementsFile) && beforeDigest !== digest(value))
      changes.push({ path: skillRequirementsFile, action: 'replace', requirements: value, beforeDigest })
  }
  if ('files' in data)
    for (const raw of list(data, 'files', 64)) {
      const file = asObject(raw),
        path = string(file, 'name')
      if (!isGeneratedPath(path)) throw Failure.invalid()
      safe(path, 200)
      const available = take(path)
      if ('from' in file) {
        shape(file, 'name', 'from')
        const from = string(file, 'from')
        if (!isGeneratedPath(from)) throw Failure.invalid()
        if (!take(from) || !available) continue
        if (old.has(path) || !old.has(from) || !('text' in asObject(old.get(from)))) throw Failure.invalid()
        changes.push({ path, from, action: 'rename', beforeDigest: digest(old.get(from)) })
      } else if ('remove' in file) {
        shape(file, 'name', 'remove')
        if (file.remove !== true) throw Failure.invalid()
        if (!available) continue
        if (!old.has(path) || !('text' in asObject(old.get(path)))) throw Failure.invalid()
        changes.push({ path, action: 'delete', beforeDigest: digest(old.get(path)) })
      } else {
        shape(file, 'name', 'text')
        const value = safe(text(file, 'text', 12000), 12000)
        if (!available) continue
        if (!old.has(path)) changes.push({ path, action: 'add', text: value })
        else {
          const before = asObject(old.get(path))
          if (string(before, 'text') !== value)
            changes.push({ path, action: 'replace', text: value, beforeDigest: digest(before) })
        }
      }
    }
  if (!seen.size) throw Failure.invalid()
  return changes
}
export function checkSkillVersion(input: Json, base: SkillBase) {
  if (
    positive(input, 'draftRevision') !== base.revision ||
    string(input, 'draftDigest') !== base.digest ||
    base.document.state !== 'draft'
  )
    throw conflict()
}
export function chooseFiles(input: Json, values: SkillFileSuggestion[], base: SkillBase) {
  const byPath = new Map(values.map((value) => [value.path, value])),
    chosen = new Set<string>()
  function path(value: unknown) {
    if (typeof value !== 'string' || !byPath.has(value) || chosen.has(value)) throw Failure.invalid()
    chosen.add(value)
    return value
  }
  const accepted = list(input, 'accepted', 66).map(path)
  const rejected = list(input, 'rejected', 66).map(path)
  if (!chosen.size) throw Failure.invalid()
  const old = tree(base),
    files: Json[] = [],
    deleted: string[] = []
  let manifest = string(base.document, 'manifest'),
    requirements = asObject(base.document.requirements)
  for (const name of accepted) {
    const item = found(byPath.get(name))
    if (item.action === 'delete') deleted.push(name)
    else if (item.action === 'rename') {
      deleted.push(item.from)
      files.push({ name, text: string(asObject(old.get(item.from)), 'text') })
    } else if ('requirements' in item) requirements = item.requirements
    else if (name === main) manifest = item.text
    else files.push({ name, text: item.text })
  }
  const save = {
    id: base.id,
    expectedRevision: base.revision,
    requestId: input.requestId,
    title: base.document.title,
    manifest,
    requirements: { ...requirements, confirmed: false },
    files,
    deleted,
  }
  return {
    accepted: [...accepted, ...deleted.filter((path) => !accepted.includes(path))],
    rejected,
    save,
    done: chosen.size === values.length,
  }
}
