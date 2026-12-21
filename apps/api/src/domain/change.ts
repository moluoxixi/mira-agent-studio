import type { Member } from '@mira/contracts/identity'
import type { Model } from '@mira/contracts/models'
import type { Service } from '@mira/contracts/mcp'
import type { Action, Audit, Run, Space } from '@mira/domain/types'

export type Change = {
  team: Space
  me: Member
  providers: Model[]
  apiBinding?: import('@mira/contracts/authoring').ApiBinding
  discovered?: Service
  runs: Run[]
  origin?: string
}

export type WorkspaceCommand = Change & {
  now: number
  owner: boolean
  publisher: boolean
  audit(action: string, target: string, detail?: string, result?: string): { event: Audit; result?: string }
}

export type ApplyChange = (context: Change, input: Action) => ReturnType<WorkspaceCommand['audit']>
