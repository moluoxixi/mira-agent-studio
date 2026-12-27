export const operations = { remove: 'agent.delete', save: 'agent.save' } as const

export const agentEndpoints = {
  available: '/api/v1/agents/available',
  resolve: '/api/v1/agents/resolveRoute',
  collaborators: '/api/v1/agents/collab/list',
  save: '/api/action',
  trial: '/api/run',
  agents: '/api/v1/agents/',
  creation: '/api/v1/creation/',
  releases: '/api/v1/deployments/',
  grants: '/api/v1/grants/',
  bindings: '/api/v1/bindings/',
}
