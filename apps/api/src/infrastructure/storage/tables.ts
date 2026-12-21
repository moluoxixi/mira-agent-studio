// Keep the projection and backup inventory independent of service initialization.
const gatewayTables = [
  'gatewaySpaces',
  'mcpAccess',
  'gatewayCalls',
  'gatewayEvents',
  'gatewayOrders',
  'gatewayReceipts',
] as const
export const logTables = ['logEvents', 'logArchive', 'logBatches', 'logPolicies', 'logGaps'] as const
export const recoveryTables = [
  'recoverySettings',
  'recoveryEvents',
  'recoveryCopies',
  'recoveryErasures',
] as const
const skillDistributionTables = ['skillDistributions'] as const
const inboxTables = ['inboxReceipts', 'inboxHandovers'] as const
const noticeTables = ['noticeRoutes', 'noticeDeliveries'] as const
const exportPolicyTables = ['exportPolicies'] as const
const incidentTables = ['incidentCases', 'incidentFacts', 'incidentScans', 'incidentHolds'] as const
const retentionTables = ['retentionPolicies', 'retentionPending'] as const
const impactTables = ['impactEvents', 'impactNotices', 'impactReviews'] as const

// PostgreSQL is the durable store in this profile. The existing SQLite domain model
// and FTS5 index are in-process projections only. No on-disk SQLite is opened.
// Keep rowids for stable ordering, paging, and the initial deployment operator.
export const tables = [
  'accounts',
  'spaces',
  'memberships',
  'sessions',
  'invites',
  'federation',
  'connections',
  'documents',
  'runs',
  'audit',
  'jobs',
  'jobEvents',
  'jobLeases',
  'terminalNotices',
  'conversations',
  'staffCases',
  'staffMemories',
  'staffPlans',
  'catalog',
  'skillReceipts',
  'skillFiles',
  'skillDrafts',
  ...gatewayTables,
  ...logTables,
  ...recoveryTables,
  ...skillDistributionTables,
  ...inboxTables,
  ...noticeTables,
  ...exportPolicyTables,
  ...incidentTables,
  ...retentionTables,
  ...impactTables,
  'operations',
  'quality',
  'billingCalls',
  'billingEntries',
  'policyIssues',
  'policyLinks',
  'fileAssets',
] as const
