import type { JobEvent } from '@mira/contracts/jobs/events'

export type TimelineRow = JobEvent & { fromSeq: number }

// Text is streamed in bursts. A gap, a different run or a fresh attempt must
// remain visible, even when the surrounding events happen to be text.
export function timelineRows(events: readonly JobEvent[]) {
  const rows: TimelineRow[] = []
  for (const event of events) {
    const last = rows.at(-1)
    const join =
      event.type === 'text' &&
      last?.type === 'text' &&
      event.seq === last.seq + 1 &&
      event.job === last.job &&
      event.run === last.run &&
      event.parent === last.parent &&
      event.attempt === last.attempt
    if (join) rows.pop()
    rows.push({ ...event, fromSeq: join ? last.fromSeq : event.seq })
  }
  return rows.reverse()
}

export function eventNumber(row: TimelineRow) {
  return row.fromSeq === row.seq ? String(row.seq) : row.fromSeq + '–' + row.seq
}
