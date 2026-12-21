import type { Origin } from './knowledge.ts'

export type ResourceFile = {
  name: string
  text: string
  /** A displayed collaboration status only. Not passed into the answer prompt. */
  abstained?: boolean
  original?: boolean
  origin?: Origin
}
