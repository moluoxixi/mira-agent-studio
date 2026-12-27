import { gatewayQueries } from './repository.generated.ts'
import type { Connection } from '../../shared/src/repository.ts'
import { seconds } from '../../shared/src/authority.ts'

// A fresh random interaction id is issued for every round. The same id is
// never reused for another deposit, even when the call or order survives.
export function queueCleanup(db: Connection, id: string, round: number, reason: string) {
  if (gatewayQueries(db).addEvents({ id: 'first:' + id, digest: String(round), received: seconds() }).changes)
    gatewayQueries(db).addAudit({ at: Date.now(), correlation: id, detail: reason + ':' + round })
}

type Close =
  | ['reconfirmed' | 'terminal' | 'renewed' | 'expired' | 'authority_event', string]
  | ['session_revoked', string, string]
  | ['issuer_transfer']

// All filters are fixed. The closing decision and the cleanup obligation
// belong to the same transaction, including an offline issuer transfer.
export function closeWaiting(db: Connection, ...command: Close) {
  const [reason, id, authorization] = command
  const rows =
    reason === 'session_revoked'
      ? gatewayQueries(db).updateInteractionsStateRevisionByStateOwnerAuthorization({
          owner: id,
          authorization,
        })
      : reason === 'issuer_transfer'
        ? gatewayQueries(db).updateInteractionsStateRevisionByState({})
        : reason === 'renewed'
          ? gatewayQueries(db).updateInteractionsStateRevisionByStateCall({ call: id })
          : reason === 'expired' || reason === 'authority_event'
            ? gatewayQueries(db).updateInteractionsStateRevisionByStateId({ id })
            : gatewayQueries(db).updateInteractionsStateRevisionByStateOperation({ operation: id })
  for (const row of rows) queueCleanup(db, String(row.id), Number(row.round), reason)
}
