import { Failure, type BoundStatements, type RecoveryJournal } from '../core/public.ts'
import { AccessStore } from './store.generated.ts'

export function openJournal(db: BoundStatements, installationId: string): RecoveryJournal {
  const store = new AccessStore(db)
  return {
    latest: () => store.accessCut({ installationId }),
    after: (position) => store.accessUnpublished({ installationId, position }),
    advance(entry, previousRecoveryPoint) {
      if (
        store.accessAppend({ ...entry, installationId }) !== 1 ||
        store.accessCheckpoint({ recoveryPoint: entry.position, installationId, previousRecoveryPoint }) !== 1
      )
        throw Failure.unavailable()
    },
    entry(position) {
      const row = store.accessJournalRead({ installationId, position })
      if (!row) throw Failure.unavailable()
      return row
    },
    seal(position, journal, journalHash) {
      if (store.accessJournal({ journal, journalHash, installationId, position }) !== 1)
        throw Failure.unavailable()
    },
  }
}
