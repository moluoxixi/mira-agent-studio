import { platformApi as paths } from './api.ts'
import { checked, endpoint, rows } from '../governance/public.ts'
import { PlatformError } from '../../../utils/request/platform.ts'

const batches = endpoint(paths.batches, { files: 'array', tables: 'array', items: 'array' })
const source = { table: 'string', fileId: 'string?' } as const
const preview = endpoint(paths.batches, {
  ...source,
  jobId: 'string',
  attemptId: 'string',
  totalRows: 'number',
  skippedColumns: 'number',
  columns: 'array',
  samples: 'array',
})
const status = {
  ...source,
  batchId: 'string',
  revision: 'number',
  firstRow: 'number',
  lastRow: 'number',
  processed: 'number',
  remaining: 'number',
  totalRows: 'number',
  passed: 'boolean',
  extraAnswerRows: 'number?',
  complete: 'boolean',
  counts: 'object',
  pending: 'object?',
} as const
const progress = endpoint(paths.progress, { ...status, items: 'array' })
export const startBatch = endpoint(paths.start, status)
export const resumeBatch = endpoint(paths.resume, status)
export const correctRow = endpoint(paths.correct, { fields: 'object', dataRow: 'number', revision: 'number' })

function tables(names: unknown[]) {
  if (names.length > 256 || names.length !== new Set(names).size) throw new PlatformError(502, 'BAD_RESPONSE')
  return names.map((name) => {
    if (
      typeof name !== 'string' ||
      !name ||
      name.trim() !== name ||
      name.length > 128 ||
      /[\x00-\x1f\x7f-\x9f]/.test(name)
    )
      throw new PlatformError(502, 'BAD_RESPONSE')
    return name
  })
}

export async function listBatches(jobId: string) {
  const data = await batches({ jobId })
  const files = rows(data.files, { fileId: 'string', name: 'string', tables: 'array' }).map((file) => ({
    ...file,
    tables: tables(file.tables),
  }))
  const items = rows(data.items, {
    ...source,
    batchId: 'string',
    totalRows: 'number',
    nextRow: 'number',
    lastRow: 'number',
    createdMs: 'number',
  })
  for (const batch of items) tables([batch.table])
  return { tables: tables(data.tables), files, items }
}

export async function previewSource(
  selected: { jobId: string; attemptId: string; fileId?: string; table: string },
  signal?: AbortSignal,
) {
  const data = await preview({ ...selected, view: 'preview' }, signal)
  const columns = tables(data.columns)
  if (
    data.jobId !== selected.jobId ||
    data.attemptId !== selected.attemptId ||
    data.fileId !== selected.fileId ||
    data.table !== selected.table ||
    data.totalRows < 1 ||
    data.totalRows > 100000 ||
    data.samples.length !== Math.min(data.totalRows, 3) ||
    !columns.length ||
    columns.length > 6 ||
    data.skippedColumns < 0 ||
    data.skippedColumns + columns.length > 64
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  let previous = 1
  const samples = rows(data.samples, { sourceRow: 'number', cells: 'array' }).map(({ sourceRow, cells }) => {
    if (sourceRow <= previous || cells.length !== columns.length) throw new PlatformError(502, 'BAD_RESPONSE')
    previous = sourceRow
    return {
      sourceRow,
      cells: cells.map((cell) => {
        if (typeof cell !== 'string' || Array.from(cell).length > 80)
          throw new PlatformError(502, 'BAD_RESPONSE')
        return cell
      }),
    }
  })
  return { ...data, columns, samples }
}

export async function batchProgress(batchId: string, after?: number) {
  const data = await progress({ batchId, after })
  tables([data.table])
  const pending = data.pending && checked(data.pending, { first: 'number', last: 'number' })
  const counts = checked(data.counts, {
    confirmed: 'number?',
    deviation: 'number?',
    indeterminate: 'number?',
    corrected: 'number?',
  })
  const items = rows(data.items, {
    dataRow: 'number',
    sourceRow: 'number',
    state: 'string',
    reason: 'string',
    revision: 'number',
  })
  const totals = [counts.confirmed, counts.deviation, counts.indeterminate, counts.corrected].map(
    (n) => n ?? 0,
  )
  const whole = data.complete && data.firstRow === 1 && data.lastRow === data.totalRows
  if (
    data.batchId !== batchId ||
    data.revision < 1 ||
    data.totalRows < 1 ||
    data.processed < 0 ||
    data.remaining < 0 ||
    data.firstRow < 1 ||
    data.lastRow < data.firstRow ||
    data.lastRow > data.totalRows ||
    data.processed + data.remaining !== data.lastRow - data.firstRow + 1 ||
    data.complete !== (data.remaining === 0) ||
    data.complete === !!pending ||
    (pending && (pending.first !== data.firstRow + data.processed || pending.last !== data.lastRow)) ||
    totals.some((n) => n < 0) ||
    totals.reduce((sum, n) => sum + n, 0) !== data.processed ||
    items.length > data.processed ||
    items.some(
      (row, i) =>
        row.dataRow <= (items[i - 1]?.dataRow ?? after ?? 0) ||
        row.dataRow < data.firstRow ||
        row.dataRow >= data.firstRow + data.processed ||
        row.sourceRow < 2 ||
        !Object.hasOwn(counts, row.state) ||
        !counts[row.state as keyof typeof counts],
    ) ||
    whole !== (data.extraAnswerRows !== undefined) ||
    (data.extraAnswerRows !== undefined && (data.extraAnswerRows < 0 || data.extraAnswerRows > 100000)) ||
    data.passed !== (whole && data.extraAnswerRows === 0 && counts.confirmed === data.totalRows)
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
  return { ...data, pending, counts, items }
}
