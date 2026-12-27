import { skillRequirementsFile } from '@mira/contracts/skills'
import { readRequirements } from './platformFiles.ts'
import { unzipSync } from 'fflate'
import { importSkill } from '@mira/domain/skill'
import {
  maxSkillArchive,
  maxSkillFileBytes,
  maxSkillFiles,
  maxSkillBytes,
  packagePath,
  splitSkillFiles,
} from '@mira/domain/skill-files'
import { readDocument, fileIssue } from './documentBytes.ts'

// Read the archive in memory. Preserve file bytes without writing paths to
// disk, interpreting code, or including implementation files in model input.
export function openSkillPackage(bytes: Uint8Array) {
  if (bytes.length > maxSkillArchive) throw Error('技能压缩包最多 512 KB，请精简后重试')
  const manifestPattern = /^(?:[^./\\:][^/\\:]*\/)?SKILL\.md$/i
  const keys: string[] = []
  const manifests: string[] = []
  // Resolve the package root before decompressing so a sibling tree cannot
  // be attached to the selected Skill, regardless of archive entry order.
  unzipSync(bytes, {
    filter: (entry) => {
      if (!entry.name.endsWith('/')) keys.push(entry.name)
      if (manifestPattern.test(entry.name)) manifests.push(entry.name)
      return false
    },
  })
  if (manifests.length !== 1) throw Error('请在压缩包根目录或唯一的技能目录下提供一份 SKILL.md')
  const root = manifests[0],
    prefix = root.slice(0, -'SKILL.md'.length)
  const declaration = prefix + skillRequirementsFile
  const candidates = keys.filter((k) => k.toLowerCase() === declaration.toLowerCase())
  if (candidates.length > 1 || (candidates.length && candidates[0] !== declaration))
    throw Error('依赖清单重复或文件名有误，请保留一份 ' + skillRequirementsFile)
  const accepted = new Set<string>()
  let size = 0
  const entries = unzipSync(bytes, {
    filter: (entry) => {
      const key = entry.name
      if (key === root) {
        if (entry.originalSize > 65536) throw Error('SKILL.md 过长，最多 64 KB')
        return true
      }
      if (key === declaration) {
        if (entry.originalSize > 32768) throw Error('依赖清单过长，最多 32 KB')
        return true
      }
      if (!key.startsWith(prefix)) return false
      const name = key.slice(prefix.length)
      if (!packagePath(name)) return false
      size += entry.originalSize
      if (accepted.size >= maxSkillFiles || entry.originalSize > maxSkillFileBytes || size > maxSkillBytes)
        throw Error('压缩包中的文件过多或过长，最多 64 份、单份 256 KB、合计 384 KB')
      if (accepted.has(name)) throw Error('技能包中有重复的文件名')
      accepted.add(name)
      return true
    },
  })
  const manifest = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(entries[root])
  const documents = [...accepted].map((name) => readDocument(name, entries[prefix + name]))
  const issue = fileIssue(documents)
  if (issue) throw Error('文件过长或不符合要求。' + issue)
  return {
    skill: importSkill(manifest),
    manifest,
    requirements: candidates.length ? readRequirements(entries[declaration]) : undefined,
    ...splitSkillFiles(documents),
    ignored: keys.length - documents.length - candidates.length - 1,
  }
}
