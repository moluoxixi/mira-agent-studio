// POST /api/billing -> billingApi(store, user, x). Register both tables in postgres.tables.
// Store startup -> initBilling(db). After interrupted runs -> recoverBilling(store).
// Task centre -> billingTodos(store, team, userId) returns {id,title,at,due,owner,path,action}[].
// Store.changeConnection -> recordModelPrice(store, teamId, actorId, before, after, reason?).
// The runtime boundary is server/usage.ts. beginExternal(store,team,run,
// {kind:'mcp'|'knowledge'|'a2a'|'workspace',service,units?,id?}) returns the call ID.
// endExternal(store,team,run,id,{status:'done'|'error'|'cancelled',units?,amount?}).
export { initBilling, recordModelPrice } from './billing-data.ts'
export { billingApi, billingTodos } from './billing-api.ts'
export { recoverBilling } from './usage.ts'
