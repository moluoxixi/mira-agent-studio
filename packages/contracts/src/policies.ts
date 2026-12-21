import type { DocumentMeta, Origin } from './knowledge.ts'

export type PolicyEdition = {
  doc: string
  v: number
  meta: DocumentMeta
  topic: string
  scope: string
  part: number
  sentence: number
  owner: string
  approver: string
  submittedBy: string
  submitted: number
  from: number
  until: number
  decision?: 'approved' | 'rejected' | 'withdrawn'
  decided?: number
  reason?: string
  endedBy?: string
  originalUntil?: number
}
export type PolicyDocument = {
  doc: string
  owner: string
  approver: string
  editions: PolicyEdition[]
}

export type PolicyVerdict = 'verified' | 'error' | 'unknown'
export type PolicyCitation = Origin & {
  doc: string
  version: number
  part: string
  sentence: number
  scope: string
  topic: string
  name: string
  from: number
  until: number
}
export type PolicyFinding = {
  status: PolicyVerdict
  kind: 'quote' | 'calculation' | 'inference'
  message: string
  citations: PolicyCitation[]
}
export type PolicyVerification = {
  status: PolicyVerdict
  label: string
  checkedAt: number
  next: string
  findings: PolicyFinding[]
}
