// Integration contract (synchronous, no enclosing transaction).
// Store after initGateway and initLogs: initIncident(db). Postgres: ...incidentTables.
// POST /api/incident: reply(incidentApi(store, user, input)).
// Every 30 s: tickIncident(store). In serviceTodos:
// for (const item of incidentTodos(store,team,me)) add(item)
// Business.vue: mount <IncidentPanel :key="team.id"/> on business/incident[/id].
// A publisher must also be able to follow business/incident/<id> from Inbox.
// See shared/incident.ts for the safe event contract.
export { initIncident, incidentTables } from './incident-data.ts'
export { tickIncident } from './incident-detect.ts'
export { incidentApi, incidentTodos } from './incident-api.ts'
