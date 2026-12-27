import { isSkillRequirements, skillRequirementsFile } from '@mira/contracts/skills'
import { skillIssues } from '@mira/domain/skill-requirements'
import { importSkill } from '@mira/domain/skill'
import { Failure, asObject, list, string, type Json } from '../core/public.ts'

const credential =
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|\beyJ[\w-]{6,}\.[\w-]+\.[\w-]+|\bbearer\s+[\w.~/+-]{12,}|\bsk-[\w-]{16,}|\b(?:api[_-]?key|access[_-]?token|client[_-]?secret)["']?\s*[:=]\s*["']?[\w.~/+-]{10,}/i
const reserved = new Set([
  '__macosx',
  'node_modules',
  '__pycache__',
  'skill.md',
  skillRequirementsFile.toLowerCase(),
])

export function plain(value: unknown, limit: number) {
  if (
    typeof value !== 'string' ||
    value.length > limit ||
    /[\u0000\ud800-\udfff]/u.test(value) ||
    credential.test(value)
  )
    throw Failure.invalid()
  return value
}

function name(value: unknown) {
  const path = plain(value, 200)
  const parts = path.split('/')
  if (
    parts.length > 12 ||
    /[\\:\x00-\x1f\x7f]/.test(path) ||
    parts.some(
      (part) =>
        !part ||
        part.trim() !== part ||
        part.startsWith('.') ||
        part.endsWith('.') ||
        reserved.has(part.toLowerCase()),
    )
  )
    throw Failure.invalid()
  return path
}

export function bytes(file: Json) {
  if (!Object.hasOwn(file, 'name')) throw Failure.invalid()
  const keys = Object.keys(file).length
  if (keys === 2 && !('encoding' in file)) return Buffer.from(plain(file.text, 262144))
  if (keys !== 3 || file.encoding !== 'base64' || typeof file.data !== 'string' || file.data.length > 349528)
    throw Failure.invalid()
  const data = Buffer.from(file.data, 'base64')
  if (data.toString('base64') !== file.data || credential.test(data.toString('utf8'))) throw Failure.invalid()
  return data
}

export function packageFiles(data: Json) {
  return list(data, 'files', 64).map(asObject)
}

// A single exact patch applies to the complete prior tree. Validate normalized names and byte limits after merging.
export function merge(
  before: Json | null,
  manifest: string,
  requirements: unknown,
  updates: unknown[],
  deletes: unknown[],
) {
  if (!isSkillRequirements(requirements)) throw Failure.invalid()
  plain(JSON.stringify(requirements), 32768)
  if (Buffer.byteLength(plain(manifest, 65536)) > 65536 || updates.length > 64 || deletes.length > 64)
    throw Failure.invalid()
  const files = new Map<string, Json>(),
    touched = new Set<string>()
  if (before) for (const file of packageFiles(before)) files.set(name(file.name), file)
  for (const removed of deletes) {
    const path = name(removed)
    if (touched.has(path) || !files.delete(path)) throw Failure.invalid()
    touched.add(path)
  }
  for (const value of updates) {
    const file = asObject(value),
      path = name(file.name)
    if (touched.has(path)) throw Failure.invalid()
    touched.add(path)
    files.set(path, file)
  }
  if (files.size > 64) throw Failure.invalid()
  const paths = new Set([...files.keys()].map((path) => path.normalize('NFC').toLowerCase()))
  if (paths.size !== files.size) throw Failure.invalid()
  for (const path of paths) {
    for (let index = path.indexOf('/'); index >= 0; index = path.indexOf('/', index + 1))
      if (paths.has(path.slice(0, index))) throw Failure.invalid()
  }
  let size = 0
  const next = [...files.keys()].sort().map((path) => {
    const file = files.get(path)!
    const length = bytes(file).length
    size += length
    if (length > 262144 || size > 393216) throw Failure.invalid()
    return structuredClone(file)
  })
  return { manifest, requirements: structuredClone(requirements), files: next }
}

export function publish(draft: Json) {
  if (!isSkillRequirements(draft.requirements)) throw Failure.invalid()
  if (skillIssues(draft.requirements).length) throw new Failure(409, 'SKILL_REQUIREMENTS_INCOMPLETE')
  return validateSkillFiles(draft)
}

export function validateSkillFiles(draft: Json) {
  let skill
  try {
    skill = importSkill(string(draft, 'manifest'))
  } catch {
    throw Failure.invalid()
  }
  let context = skill.content,
    total = 0,
    count = 0
  for (const file of packageFiles(draft)) {
    const path = name(file.name)
    if ('encoding' in file || !/^(references|assets)\/[^/]+\.(txt|md|csv)$/i.test(path)) continue
    const body = plain(file.text, 12000)
    total += body.length
    if (++count > 12 || path.length > 140 || !body.trim() || total > 16000) throw Failure.invalid()
    context += '\n\n' + path + '\n' + body
  }
  return { slug: skill.slug, description: skill.description, context }
}
