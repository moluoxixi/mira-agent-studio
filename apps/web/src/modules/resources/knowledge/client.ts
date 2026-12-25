import { requestKnowledge, requestPolicyDoc } from './api'
import { team, state } from '../../../composables/useSession'
import type { DocumentVersion, DocumentRequest, Excerpt, SearchRequest } from '@mira/contracts/knowledge'
export function readVersion(id: string, doc: string, v: number) {
  const request: DocumentRequest = { team: team.value.id, id, doc, v, op: 'read' }
  return requestKnowledge<DocumentVersion>(request)
}
export function searchLibrary(id: string, question: string) {
  const request: SearchRequest = { op: 'search', team: team.value.id, id, question }
  return requestKnowledge<Excerpt[]>(request)
}
export function checkAccess(team: string, id: string) {
  return requestPolicyDoc<{ epoch: string; changed: boolean }>({
    op: 'access',
    team,
    id,
    stamp: state.value.stamp,
  })
}
