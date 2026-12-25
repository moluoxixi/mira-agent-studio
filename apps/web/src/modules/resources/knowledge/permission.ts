import type { RouteContext } from '../../../router/routes'
export const showInWorkspace = ({ state, edit }: RouteContext) =>
  edit ||
  !!state.enterprise?.enabled ||
  state.team.services.some((s) => !!s.knowledgeAccess && s.knowledgeAccess !== 'none')
