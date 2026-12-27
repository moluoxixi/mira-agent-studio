import type { SkillDocument } from '@mira/contracts/skills'
import { strToU8, zipSync } from 'fflate'
import { identical, asBytes } from './documentBytes.ts'
import { fileIssue } from './skillDocuments.ts'

export type SkillSnapshot = { manifest: string; files: SkillDocument[] }
export function changes(before: SkillDocument[], after: SkillDocument[]) {
  const problem = fileIssue(after)
  if (problem) throw Error(problem)
  return {
    files: after.filter((f) => !before.some((old) => identical(old, f))),
    deleted: before.filter((old) => !after.some((f) => f.name === old.name)).map((f) => f.name),
  }
}
export function packSnapshot(snapshot: SkillSnapshot) {
  const issue = fileIssue(snapshot.files)
  if (issue) throw Error(issue)
  const files: Record<string, Uint8Array> = Object.create(null)
  files['SKILL.md'] = strToU8(snapshot.manifest)
  for (const item of snapshot.files) files[item.name] = asBytes(item)
  return new Uint8Array(zipSync(files))
}
