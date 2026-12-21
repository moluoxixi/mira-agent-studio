import type { KnowledgeFolder } from '@mira/contracts/knowledge'
export type Node = KnowledgeFolder & { depth: number; parents: string[]; path: string; expandable: boolean }
export function flattenFolders(folders: KnowledgeFolder[]) {
  const output: Node[] = []
  const seen = new Set<string>()
  function visit(parent: string | undefined, parents: string[], names: string[]) {
    const children = folders
      .filter((f) => f.parent === parent)
      .sort((a, b) => a.name.localeCompare(b.name, 'zh'))
    for (const f of children) {
      if (seen.has(f.id)) continue
      seen.add(f.id)
      output.push({
        ...f,
        depth: parents.length,
        parents,
        path: [...names, f.name].join(' / '),
        expandable: folders.some((x) => x.parent === f.id),
      })
      visit(f.id, [...parents, f.id], [...names, f.name])
    }
  }
  visit(undefined, [], [])
  return output
}
export function withinFolder(nodes: Node[], selected: string, folder?: string) {
  return !selected || folder === selected || !!nodes.find((n) => n.id === folder)?.parents.includes(selected)
}
