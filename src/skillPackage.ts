import { unzipSync, zipSync, strToU8 } from 'fflate'
import { importSkill, exportSkill } from '../shared/skill.ts'
import type { Skill, SkillVersion } from '../shared/types.ts'
import type { ResourceFile } from '../shared/web.ts'

export function packageSkill(skill: Skill, version: SkillVersion) {
  const entries: Record<string, Uint8Array> = { 'SKILL.md': strToU8(exportSkill(skill, version)) }
  for (const f of version.files || []) entries[f.name] = strToU8(f.text)
  return new Uint8Array(zipSync(entries))
}

// Only decode content selected from the archive in memory. No files are
// extracted to the host, and unrelated files (including scripts) are ignored.
export function openSkillPackage(bytes: Uint8Array) {
  if (bytes.length > 512 * 1024) throw Error('技能压缩包最多 512 KB，请仅保留文字资料')
  const manifest = /^(?:[^./\\:][^/\\:]*\/)?SKILL\.md$/i
  const linked = /^(?:[^./\\:][^/\\:]*\/)?(?:references|assets)\/[^/\\:\0]+\.(?:txt|md|csv)$/i
  const accepted = new Set<string>()
  let total = 0
  const files = unzipSync(bytes, {
    filter: (entry) => {
      const key = entry.name
      if (key.includes('..') || key.includes('\0') || (!manifest.test(key) && !linked.test(key))) return false
      total += entry.originalSize
      if (entry.originalSize > (manifest.test(key) ? 65536 : 48000) || total > 150000 || accepted.size >= 13)
        throw Error('压缩包中的文档过多或过长')
      if (accepted.has(key)) throw Error('技能包中有重复的文件名')
      accepted.add(key)
      return true
    },
  })
  const roots = Object.keys(files).filter((name) => manifest.test(name))
  if (roots.length !== 1) throw Error('请在压缩包根目录或唯一的技能目录下提供一份 SKILL.md')
  const path = roots[0],
    prefix = path.slice(0, -'SKILL.md'.length)
  function decode(name: string) {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(files[name]).trim()
    if (!text || text.includes('\0')) throw Error('请确认技能包中的文件均为有效的 UTF-8 文字')
    return text
  }
  const attachments: ResourceFile[] = []
  let chars = 0
  for (const key of Object.keys(files)) {
    if (!linked.test(key) || !key.startsWith(prefix)) continue
    const name = key.slice(prefix.length)
    if (!/^(references|assets)\/[^/]+$/i.test(name)) continue
    const text = decode(key)
    chars += text.length
    if (name.length > 140 || text.length > 12000 || chars > 16000)
      throw Error('请缩短附录名称或正文，全部附录合计最多 16000 字')
    attachments.push({ name, text })
  }
  return { skill: importSkill(decode(path)), files: attachments }
}
