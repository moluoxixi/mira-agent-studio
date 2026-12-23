import type { ImpactPreview } from './impact.ts'

export const status = {
  unauthenticated: 401,
  forbidden: 403,
  missing: 404,
  conflict: 409,
  tooLarge: 413,
  saturated: 429,
  failed: 500,
  unavailable: 503,
} as const

// HTTP carries the code. Keep the existing JSON envelope for older clients.
export type ApiProblem = {
  message: string
  impactPreview?: ImpactPreview
  code?: 'RECONFIRM_REQUIRED' | 'SUBMISSION_CONFLICT' | 'TARGET_AUTHORIZATION_UNAVAILABLE'
}
