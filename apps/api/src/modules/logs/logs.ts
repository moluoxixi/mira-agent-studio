// Call initLogs(db, this.telemetry) after creating the business tables. Mirror logTables in infrastructure/storage/tables.ts.
// Use recent.filter(runVisibility(this, team, me)) before mapping projectRun in Store.state.
// Source projections capture jobs, runs, staffCases, audit, billing and gateway metadata.
// Other producers may call emitEvent(store, team.id, { kind: 'system', source: 'queue',
//   id: stableEventId, status: 'timeout', job, run, step, code: 'QUEUE_TIMEOUT', ms }).
// Send identifiers only. Do not pass user content.
// Monitor collectors via logGap(store, team, source, dropped), logRecovered(store, team, source).
// Billing and tasks can consume logSignals(store, teamId, since). Alerts stay in billing.
export { initLogs, emitEvent, logGap, logRecovered } from './logs-data.ts'
export { logsApi, logSignals } from './logs-query.ts'
