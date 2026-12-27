import type { StaffCase, StaffPlan } from '@mira/domain/staff'

export type StoredPlan = StaffPlan & { access: string; eventKey?: string; epoch?: string }
export type CaseFile = StaffCase & { team: string; scope: string; nonce: string; requestHash?: string }
