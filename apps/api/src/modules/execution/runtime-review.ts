import type { DatabaseSync } from 'node:sqlite'
import type { RuntimeReview } from '@mira/domain/web'
import { terminalEnabled } from '../inbox/public.ts'

// Operator overview. No tenant identifiers, job details, subjects or amounts.
export function runtimeReview(db: DatabaseSync, now = Date.now()): RuntimeReview {
  const count = (sql: string, ...values: number[]) => Number(db.prepare(sql).get(...values)?.n)
  const waiting = count(
    "SELECT count(*) n FROM jobs WHERE status IN ('queued','scheduled') AND due<?",
    now - 300000,
  )
  const expired = count(
    `SELECT count(*) n FROM jobs j LEFT JOIN jobLeases l ON j.id=l.job AND j.team=l.team
    WHERE j.status='running' AND (l.job IS NULL OR l.until<=? OR l.attempt<>json_extract(j.body,'$.attempt'))`,
    now,
  )
  const receipts = count(
    `SELECT count(*) n FROM operations WHERE json_extract(body,'$.state') IN ('accepted','unknown')
    OR (json_extract(body,'$.state')='sending' AND at<?)`,
    now - 300000,
  )
  const manual = count("SELECT count(*) n FROM terminalNotices WHERE state='manual'")
  const pending = count("SELECT count(*) n FROM terminalNotices WHERE state IN ('waiting','sending','query')")
  const cleanup = count(
    "SELECT count(*) n FROM runs WHERE json_extract(body,'$.isolation.state')='cleanup-pending'",
  )
  return { at: now, waiting, expired, receipts, manual, pending, cleanup, notices: terminalEnabled() }
}
