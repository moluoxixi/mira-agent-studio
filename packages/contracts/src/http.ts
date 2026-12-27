import type { ImpactPreview } from './impact.ts'
export type ApiProblem = {
  message: string
  impactPreview?: ImpactPreview
  code?: 'RECONFIRM_REQUIRED' | 'SUBMISSION_CONFLICT' | 'TARGET_AUTHORIZATION_UNAVAILABLE'
}
