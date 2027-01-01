import type { Views } from '../core/public.ts'

/** Cursor-based backfill of installed capability families. */
export type CatalogSources = {
  assets: {
    skills(q: Readonly<{ tenantId: string; after: number }>): Views['IndexSkillsView'][]
    souls(q: Readonly<{ tenantId: string; after: number }>): Views['IndexSkillsView'][]
    offers(q: Readonly<{ tenantId: string; after: number }>): Views['IndexOffersView'][]
  }
  agents: {
    releases(q: Readonly<{ tenantId: string; after: number }>): Views['IndexAgentsView'][]
    deployments(q: Readonly<{ tenantId: string; after: number }>): Views['IndexDeploymentsView'][]
  }
  knowledge: {
    bindings(q: Readonly<{ tenantId: string; after: number }>): Views['IndexKnowledgeView'][]
  }
}
