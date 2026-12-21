import type { Action } from '@mira/domain/types'
import { type EgressView, type Purpose, options } from '@mira/domain/egress'

// Test-only owners explicitly authorize each synthetic receiver. No default is
// installed in production, even when a connector has passed its network probe.
export async function allowDestination(
  call: (x: Action) => unknown,
  target: string,
  kind: Purpose,
  agents?: string[],
) {
  const view = (await call({ op: 'list' })) as EgressView
  const fields = options[kind].filter((k) => k !== 'orderId')
  return await call({
    op: 'save',
    rev: view.settings.revision,
    target,
    all: !agents,
    agents,
    fields,
    confirm: true,
    confirmPublic: true,
    params: kind === 'public' ? ['code'] : [],
    until: Date.now() + 3600000,
  })
}
