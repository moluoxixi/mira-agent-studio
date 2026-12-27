import { isBrief } from '@mira/contracts/agent-brief'
import { asObject, id, list, positive, type Db03Actor, type Json, type Views } from '../core/public.ts'
import type { Db03Access } from '../access/public.ts'
import type { Db03Content } from '../content/public.ts'
import type { Db03Enterprise } from '../enterprise/public.ts'

export function binding(source: string, agent: string, config: Json) {
  const model = asObject(config.model)
  return { source, agent, id: id(model, 'id'), version: positive(model, 'version') }
}

export class AgentContent {
  private readonly access: Db03Access
  readonly content: Db03Content
  readonly enterprise: Db03Enterprise | null
  constructor(access: Db03Access, content: Db03Content, enterprise: Db03Enterprise | null) {
    this.access = access
    this.content = content
    this.enterprise = enterprise
  }
  config(
    a: Db03Actor,
    row: Views['AgentCandidateView'] | Views['AgentDraftView'] | Views['AgentReleaseView'],
  ): Json {
    return this.access.content(a, 'agent', row.content_id)
  }

  instructions(a: Db03Actor, source: string, config: Json) {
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
