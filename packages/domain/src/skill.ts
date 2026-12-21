import { parseDocument } from 'yaml'
import type { Skill, SkillVersion } from '@mira/contracts/skills'
export function exportSkill(
  skill: Pick<Skill, 'slug'>,
  version: Pick<SkillVersion, 'description' | 'content' | 'manifest'>,
) {
  // Keep optional metadata, comments and line endings of an untouched import.
  // When the author edits the form, update the known fields without dropping extras.
  if (version.manifest) {
    const raw = version.manifest
    const before = importSkill(raw)
    if (
      before.slug === skill.slug &&
      before.description === version.description &&
      before.content === version.content
    )
      return raw
    const header = raw
      .trim()
      .replace(/\r\n/g, '\n')
      .match(/^---\n([\s\S]+?)\n---\n/)![1]
    const doc = parseDocument(header, { schema: 'core', uniqueKeys: true, strict: true })
    if (before.slug !== skill.slug) doc.set('name', skill.slug)
    if (before.description !== version.description) doc.set('description', version.description)
    return '---\n' + doc.toString({ lineWidth: 0 }) + '---\n\n' + version.content + '\n'
  }
  return [
    '---',
    'name: ' + skill.slug,
    'description: ' + JSON.stringify(version.description),
    '---',
    '',
    version.content,
    '',
  ].join('\n')
}
// Import the text-only subset. Never evaluate scripts, YAML tags, aliases or remote includes.
export function importSkill(file: string) {
  const [, header, body] =
    file
      .trim()
      .replace(/\r\n/g, '\n')
      .match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/) || []
  if (!header || !body?.trim()) throw Error('请提供含 name、description 和正文的 SKILL.md 文件')
  if (header.length > 8192) throw Error('Skill 元数据过长')
  const doc = parseDocument(header, { schema: 'core', uniqueKeys: true, strict: true })
  if (doc.errors.length || doc.warnings.length) throw Error('Skill 的 YAML 元数据格式不正确')
  const data = doc.toJS({ maxAliasCount: 0 })
  if (
    !data ||
    typeof data.name !== 'string' ||
    typeof data.description !== 'string' ||
    !data.description.trim()
  )
    throw Error('请填写 name 和 description')
  const slug = data.name.trim(),
    description = data.description.trim()
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug) || slug.length > 64)
    throw Error('技能标识仅支持小写字母、数字与单连字符')
  if (description.length > 1024 || body.trim().length > 8000)
    throw Error('描述最多 1024 字，正文最多 8000 字')
  return { slug, name: slug.slice(0, 40), description, content: body.trim() }
}
