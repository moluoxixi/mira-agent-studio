// Integration points for the MCP provider (local lab or opt-in trusted acceptance).
// Store: initGateway(db). Mirror gatewayTables in infrastructure/storage/tables.ts.
// The independent protocol endpoint lives in http/mcp.ts. Browser console
// management is registered with the authenticated governance routes.
// Navigation: #gateway, apps/web/src/features/gateway/pages/Gateway.vue, editor / publisher / owner.
import type { DatabaseSync } from 'node:sqlite'

export function initGateway(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='staffPlans'").get())
    db.exec(`CREATE INDEX IF NOT EXISTS staff_gateway_plans ON staffPlans(team,employee)
      WHERE json_extract(body,'$.gatewayGrant') IS NOT NULL AND json_extract(body,'$.active')=1`)
  db.exec(`
    CREATE TABLE IF NOT EXISTS mcpAccess(
      id TEXT PRIMARY KEY,team TEXT NOT NULL,server TEXT NOT NULL,at INTEGER NOT NULL,body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS mcp_grants_for_service ON mcpAccess(team,server,at);
    CREATE TABLE IF NOT EXISTS gatewaySpaces(team TEXT PRIMARY KEY,body TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS gatewayCalls(
      id TEXT PRIMARY KEY,team TEXT,enterprise TEXT,app TEXT,service TEXT,at INTEGER,untilTime INTEGER
    );
    CREATE INDEX IF NOT EXISTS gateway_meter ON gatewayCalls(enterprise,at);
    CREATE TABLE IF NOT EXISTS gatewayEvents(id TEXT PRIMARY KEY,team TEXT,at INTEGER,body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS gateway_history ON gatewayEvents(team,at);
    CREATE TABLE IF NOT EXISTS gatewayOrders(
      team TEXT,storeId TEXT,code TEXT,supplier TEXT,stock INTEGER,price INTEGER,status TEXT,revision INTEGER,
      PRIMARY KEY(team,storeId,code)
    );
    CREATE TABLE IF NOT EXISTS gatewayReceipts(
      id TEXT PRIMARY KEY,team TEXT,app TEXT,grantId TEXT,operation TEXT,body TEXT NOT NULL,
      UNIQUE(team,app,operation)
    );
    CREATE INDEX IF NOT EXISTS gateway_receipts ON gatewayReceipts(team,grantId);
  `)
}

export { gatewayApi } from './gateway-admin.ts'
export { issueGatewayDemo } from './gateway-mcp.ts'

export { namespace as gatewayTableKey } from './gateway-trust.ts'
