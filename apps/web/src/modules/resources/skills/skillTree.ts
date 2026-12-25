import type { SkillDocument } from '@mira/contracts/skills'

type Node = { path: string; name: string; parent: string; level: number; count?: number }
type Folder = { children: Map<string, Folder>; files: Node[] }
const empty = (): Folder => ({ children: new Map(), files: [] })

export function fileTree(files: SkillDocument[], folded: ReadonlySet<string>) {
  const root = empty()
  for (const file of files) {
    const parts = file.name.split('/')
    const name = parts.pop()!
    let branch = root
    for (const folder of parts) {
      let sub = branch.children.get(folder)
      if (!sub) {
        sub = empty()
        branch.children.set(folder, sub)
      }
      branch = sub
    }
    branch.files.push({ path: file.name, name, parent: parts.join('/'), level: parts.length + 1 })
  }
  const nodes: Node[] = [{ path: 'SKILL.md', name: 'SKILL.md', parent: '', level: 1 }]
  function list(branch: Folder, path: string, level: number) {
    nodes.push(...branch.files.sort((a, b) => a.name.localeCompare(b.name, 'zh')))
    for (const [name, child] of [...branch.children].sort(([a], [b]) => a.localeCompare(b))) {
      const key = path ? path + '/' + name : name
      nodes.push({ name, path: key, parent: path, level, count: child.files.length + child.children.size })
      if (!folded.has(key)) list(child, key, level + 1)
    }
  }
  list(root, '', 1)
  return nodes
}

export function expandPath(path: string, folded: Set<string>) {
  const parts = path.split('/')
  parts.pop()
  while (parts.length) {
    folded.delete(parts.join('/'))
    parts.pop()
  }
}
export function formatName(path: string) {
  const filename = path.split('/').at(-1)!
  const ext = filename.includes('.') ? filename.slice(filename.lastIndexOf('.') + 1).toLowerCase() : ''
  const labels: Record<string, string> = {
    md: 'Markdown',
    py: 'Python',
    sh: 'Shell',
    yml: 'YAML',
    yaml: 'YAML',
    js: 'JavaScript',
    mjs: 'JavaScript',
    ts: 'TypeScript',
    txt: '纯文本',
    rb: 'Ruby',
    rs: 'Rust',
    java: 'Java',
    toml: 'TOML',
    go: 'Go',
    json: 'JSON',
    html: 'HTML',
    csv: 'CSV',
    png: 'PNG',
  }
  return Object.hasOwn(labels, ext) ? labels[ext] : ext.toUpperCase() || '文件'
}
