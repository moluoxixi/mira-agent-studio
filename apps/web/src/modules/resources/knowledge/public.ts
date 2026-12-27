import { useKnowledgeSearch } from './composables/useKnowledgeSearch.ts'
import { resolveCitation as readHit, type Hit } from './enterprise.ts'

const visible = ({ title, text, citationId }: Hit) => ({ title, text, citationId })
export function useCitationSearch(signal: AbortSignal, assistant: () => string | undefined) {
  const { pending, restore, start, lookup } = useKnowledgeSearch(signal, assistant)
  return {
    pending,
    restore,
    start: async (query: string) => (await start(query)).map(visible),
    lookup: async () => (await lookup()).map(visible),
  }
}
export async function resolveCitation(citationId: string, signal?: AbortSignal, basisId?: string) {
  return visible(await readHit(citationId, signal, basisId))
}

export { libraryStatus } from './enterprise.ts'
