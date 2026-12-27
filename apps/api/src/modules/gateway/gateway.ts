import { hasStaffPlans, indexGatewayPlans, installGateway } from '../../infrastructure/storage/schema.ts'
// Integration points for the MCP provider (local lab or opt-in trusted acceptance).
// Store: initGateway(db). Mirror gatewayTables in infrastructure/storage/tables.ts.
// Gateway message processing lives in gateway-mcp.ts.
// Navigation: #gateway, apps/web/src/modules/management/gateway/index.vue, editor / publisher / owner.
import type { Connection } from '../../infrastructure/storage/repository.ts'

export function initGateway(db: Connection) {
  if (hasStaffPlans(db)) indexGatewayPlans(db)
  installGateway(db)
}

export { gatewayApi } from './gateway-admin.ts'
export { issueGatewayDemo } from './gateway-mcp.ts'

export { namespace as gatewayTableKey } from './gateway-trust.ts'
