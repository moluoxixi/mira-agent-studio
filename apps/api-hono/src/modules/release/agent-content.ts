import { isBrief } from '@mira/contracts/agent-brief'
import type { Access } from '../access/public.ts'
import type { Content } from '../content/public.ts'
import { asObject, id, list, positive, type Actor, type Json, type Views } from '../core/public.ts'
import type { Enterprise } from '../enterprise/public.ts'

export function binding(source: string, agent: string, config: Json) {
  const model = asObject(config.model)
  return { source, agent, id: id(model, 'id'), version: positive(model, 'version') }
}

export class AgentContent {
  private readonly access: Access
  readonly content: Content
  readonly enterprise: Enterprise | null
  constructor(access: Access, content: Content, enterprise: Enterprise | null) {
    this.access = access
    this.content = content
    this.enterprise = enterprise
  }
  config(
    a: Actor,
    row: Views['AgentCandidateView'] | Views['AgentDraftView'] | Views['AgentReleaseView'],
  ): Json {
    return this.access.content(a, 'agent', row.content_id)
  }

  instructions(a: Actor, source: string, config: Json) {
    let prompt =
      'soul' in config ? this.content.soulContext(a, source, config.soul) : String(config.prompt ?? '')
    const supplies =
      Array.isArray(config.skills) && config.skills.length
        ? (this.enterprise?.supplies(a, source, config.tools) ?? [])
        : []
    if ('skills' in config)
      for (const item of list(config, 'skills', 32))
        prompt += '\n\n' + this.content.skillContext(a, source, item, config, supplies)
    if (isBrief(config.brief)) {
      if (config.brief.instructions) prompt += '\n\n交付说明：' + config.brief.instructions
      if (config.brief.forbidden) prompt += '\n禁止操作：' + config.brief.forbidden
    }
    return prompt
  }
}
