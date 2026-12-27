import { packagePath } from './skill-files.ts'

// Keep external URLs and anchors inert. The viewer resolves only paths inside this package.
export function packageLink(from: string, value: string) {
  const raw = value.split(/[?#]/, 1)[0].trim()
  if (!raw || raw.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(raw)) return
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    return
  }
  const parts = from.split('/').slice(0, -1)
  for (const piece of decoded.split('/')) {
    if (piece === '.') continue
    if (piece === '..') {
      if (!parts.pop()) return
    } else parts.push(piece)
  }
  const path = parts.join('/')
  return path === 'SKILL.md' || packagePath(path) ? path : undefined
}
export function packageLinks(line: string, from = 'SKILL.md') {
  const parts: { text: string; path?: string }[] = []
  let start = 0
  for (const match of line.matchAll(/!?\[([^\]\n]{0,256})\]\(([^)\n]{1,512})\)/g)) {
    if (match.index > start) parts.push({ text: line.slice(start, match.index) })
    const path = packageLink(from, match[2])
    parts.push(path ? { text: match[1] || path, path } : { text: match[0] })
    start = match.index + match[0].length
  }
  if (start < line.length) parts.push({ text: line.slice(start) })
  return parts
}
export function missingSkillFiles(content: string, files: { name: string }[], from = 'SKILL.md') {
  const names = new Set(['SKILL.md', ...files.map((f) => f.name)])
  const missing = new Set<string>()
  let fence = ''
  for (const line of content.split(/\r?\n/)) {
    const boundary = line.trim().match(/^(`{3,}|~{3,})/)?.[1]
    if (boundary) {
      if (!fence) fence = boundary
      else if (boundary.startsWith(fence)) fence = ''
      continue
    }
    if (fence || /^(    |\t)/.test(line)) continue
    for (const part of packageLinks(line.replace(/`[^`]*`/g, ''), from)) {
      if (part.path && !names.has(part.path)) missing.add(part.path)
    }
  }
  return Array.from(missing)
}
export function brokenSkillLinks(manifest: string, files: { name: string; text?: string }[]) {
  const missing = new Set(missingSkillFiles(manifest, files))
  for (const file of files) {
    if (file.text && /\.(md|txt)$/i.test(file.name))
      for (const target of missingSkillFiles(file.text, files, file.name)) missing.add(target)
  }
  return [...missing]
}
