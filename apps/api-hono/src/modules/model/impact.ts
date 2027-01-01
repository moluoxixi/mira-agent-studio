import type { Views } from '../core/public.ts'

/** Read only the enabled domains when previewing a model change. */
export type ModelImpact = {
  releases: {
    references(
      q: Readonly<{ tenantId: string; modelId: string; modelVer: number; expiresMs: number }>,
    ): Views['ModelReleaseImpactView'] | null
    candidates(q: Readonly<{ tenantId: string }>): Views['ModelCandidateImpactView'][]
  }
  jobs: {
    modelImpact(
      q: Readonly<{ tenantId: string; modelId: string; modelVer: number }>,
    ): Views['ModelJobImpactView'] | null
  }
  staff: {
    modelImpact(
      q: Readonly<{ tenantId: string; modelId: string; modelVer: number; expiresMs: number }>,
    ): Views['ModelPlanImpactView'] | null
  }
}
