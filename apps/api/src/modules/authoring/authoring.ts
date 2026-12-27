import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Action } from '@mira/domain/types'
import { isEditor } from '@mira/domain/types'
import type { Generate } from '../models/public.ts'
import type { Runner } from '@mira/runner/sandbox'
import { allow } from '../../domain/core.ts'
import { generateLocal } from '../execution/public.ts'
import { proposal } from './proposals.ts'

// Authoring can read only the submitted text and, for tool advice, the
// discovered schema. It has no dispatcher, credentials, history or write path.
export async function propose(
  store: Workspace,
  user: string,
  x: Action,
  generate: Generate,
  sandbox: Runner | undefined,
  signal: AbortSignal,
  valid: () => boolean,
) {
  return generateLocal<ReturnType<ReturnType<typeof proposal>['parse']>>(
    store,
    user,
    x,
    generate,
    sandbox,
    signal,
    {
      valid,
      role: (me) =>
        allow(
          !me.digital && (x.op === 'skill' ? isEditor(me.role) : me.role === 'owner'),
          '没有此类草稿的编辑权',
        ),
      prepare: (team) => proposal(team, x),
    },
  )
}
