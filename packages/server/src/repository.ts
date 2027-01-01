import type { DatabaseSync, StatementResultingChanges, SQLOutputValue, SQLInputValue } from 'node:sqlite'

export type Connection = DatabaseSync

type Kind = 'text' | 'int' | 'real' | 'blob'
type Fields = Readonly<Record<string, Kind | `${Kind}?`>>
type Value<T> = T extends `${infer K}?`
  ? Value<K> | null
  : T extends 'text'
    ? string
    : T extends 'blob'
      ? Uint8Array
      : number
type RecordOf<T extends Fields> = { readonly [K in keyof T]: Value<T[K]> }
type Operation = {
  mode: 'get' | 'all' | 'run' | 'iterate'
  params: Fields
  bindings: readonly string[]
  result: Fields
  sql: string
}
type Reply<T extends Operation, R = RecordOf<T['result']>> = T['mode'] extends 'run'
  ? StatementResultingChanges
  : T['mode'] extends 'get'
    ? R | undefined
    : T['mode'] extends 'iterate'
      ? Iterable<R>
      : R[]
type Methods<T extends Record<string, Operation>> = {
  readonly [K in keyof T]: (input: RecordOf<T[K]['params']>) => Reply<T[K]>
}

function field(type: string, value: unknown): SQLInputValue {
  if (value === null && type.endsWith('?')) return null
  switch (type.replace(/\?$/, '')) {
    case 'text':
      if (typeof value === 'string') return value
      break
    case 'blob':
      if (value instanceof Uint8Array) return value
      break
    case 'real':
      if (typeof value === 'number' && Number.isFinite(value)) return value
      break
    case 'int':
      if (typeof value === 'number' && Number.isSafeInteger(value)) return value
  }
  throw Error('Invalid repository field')
}

function readRow(shape: Fields, row: Record<string, SQLOutputValue>) {
  if (Object.keys(shape).length !== Object.keys(row).length) throw Error('Invalid repository projection')
  for (const [key, type] of Object.entries(shape)) field(type, row[key])
  return row
}

function* rows(shape: Fields, source: Iterable<Record<string, SQLOutputValue>>) {
  for (const row of source) yield readRow(shape, row)
}

// Only generated domain repositories import this adapter. It never starts a transaction or opens a file.
export function repositories<const T extends Record<string, Operation>>(definitions: T) {
  const cache = new WeakMap<DatabaseSync, Methods<T>>()
  return (db: DatabaseSync): Methods<T> => {
    const previous = cache.get(db)
    if (previous) return previous
    const methods = Object.fromEntries(
      Object.entries(definitions).map(([name, op]) => [
        name,
        (input: Record<string, unknown>) => {
          if (Object.keys(input).length !== Object.keys(op.params).length)
            throw Error('Invalid repository arguments')
          const args = op.bindings.map((key) => field(op.params[key], input[key]))
          const statement = db.prepare(op.sql)
          if (op.mode === 'run') return statement.run(...args)
          if (op.mode === 'iterate') return rows(op.result, statement.iterate(...args))
          if (op.mode === 'all') return statement.all(...args).map((row) => readRow(op.result, row))
          const row = statement.get(...args)
          return row && readRow(op.result, row)
        },
      ]),
    ) as Methods<T>
    cache.set(db, methods)
    return methods
  }
}
