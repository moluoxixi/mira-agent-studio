import type { CaseEvent, CaseStatus } from '@mira/domain/quality-report'

export type Kind = 'answer' | 'case' | 'assessment' | 'policy' | 'batch' | 'grant' | 'notice'
export type Reporter = {
  user: string
  access: string
  run: string
  approved: boolean
  suggestion?: string
  at: number
}
export type Issue = {
  id: string
  agent: string
  version: number
  key: string
  rev: number
  at: number
  status: CaseStatus
  reason: string
  reports: Reporter[]
  private: boolean
  reviewer?: string
  assignee?: string
  history: CaseEvent[]
  sample?: string
  stamp?: string
  fixedVersion?: number
  previous?: string
  fixed?: string
}
