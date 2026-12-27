export type Origin = {
  library: string
  doc?: string
  version?: number
  part?: string
  scope?: string
  topic?: string
  link?: string
  // For externally managed documents, bind the result to the exact registered connection.
  external?: string
}

export type DocumentMeta = {
  folder?: string
  tags?: string[]
  disabled?: boolean
  archivedAt?: number
  format?: string
  bytes?: number
  digest?: string
  originalStored?: boolean
  id: string
  name: string
  v: number
  at: number
  by: string
  chars: number
  chunks: number
}

export type ResourceFile = {
  name: string
  text: string
  /** A displayed collaboration status only. Not passed into the answer prompt. */
  abstained?: boolean
  original?: boolean
  origin?: Origin
}
