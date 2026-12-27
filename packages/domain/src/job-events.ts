import type { TurnStatus } from '@mira/contracts/jobs'

export const terminalJob = (status: TurnStatus) => ['done', 'cancelled', 'error', 'rejected'].includes(status)
