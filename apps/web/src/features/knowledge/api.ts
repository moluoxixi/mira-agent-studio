import { api, team, state } from '../../app/studio'
import type { DocumentVersion, DocumentRequest, Excerpt, SearchRequest } from '@mira/contracts/knowledge'
export function readVersion(id: string, doc: string, v: number) {
  const request: DocumentRequest = { team: team.value.id, id, doc, v, op: 'read' }
  return api<DocumentVersion>('knowledge', request)
}
export function searchLibrary(id: string, question: string) {
  const request: SearchRequest = { op: 'search', team: team.value.id, id, question }
  return api<Excerpt[]>('knowledge', request)
}
export function checkAccess(team: string, id: string) {
  return api<{ epoch: string; changed: boolean }>('policyDoc', {
    op: 'access',
    team,
    id,
    stamp: state.value.stamp,
  })
}
