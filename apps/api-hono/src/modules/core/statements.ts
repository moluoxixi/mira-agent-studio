import type { SqlValue } from './input.ts'

type Kind = 'int' | 'text' | 'blob'
export type Fields = Readonly<Record<string, Kind | `${Kind}?`>>
type Value<K> = K extends 'int' ? number : K extends 'text' ? string : K extends 'blob' ? Buffer : never
export type Projection<T extends Fields> = {
  readonly [K in keyof T]: T[K] extends `${infer V}?` ? Value<V> | null : Value<T[K]>
}

export interface BoundStatements {
  writeBound(name: string, signature: string, values: SqlValue[]): number
  readBound<T extends Fields>(
    name: string,
    signature: string,
    values: SqlValue[],
    fields: T,
  ): Projection<T> | null
  listBound<T extends Fields>(name: string, signature: string, values: SqlValue[], fields: T): Projection<T>[]
}
