import type { Member } from '@mira/contracts/identity'
import type { DocumentVersion, Excerpt } from '@mira/contracts/knowledge'
import type { Model } from '@mira/contracts/models'
import type { Action, Audit, Run, Space } from '@mira/domain/types'
import type { Identity, Registry } from '../../modules/connections/public.ts'
import type { EnterprisePlatform } from '../../modules/tenant-knowledge/public.ts'
import type { Connection } from './repository.ts'

// Business operations do not manage login sessions, storage lifetime or restore.
export interface Workspace {
  readonly db: Connection
  readonly control?: {
    assertOnline(): void
    info(): { online: boolean; objects: boolean; cleanup: boolean }
    flush(): Promise<void>
  }
  readonly enterprise?: EnterprisePlatform
  readonly registry: Registry
  readonly knowledge: {
    read(team: Space, me: Member, input: Action): DocumentVersion
    modify(
      team: Space,
      me: Member,
      input: Action,
    ): { action: string; target: string; detail: string; result?: string }
    search(team: Space, id: string, question: string, principals?: string[], at?: number): Excerpt[]
  }
  revision: number
  providers(team: string): Model[]
  atomic<T>(fn: () => T): T
  account(id: string): { name: string; login: string }
  identity(user: string, team: string, trace?: string, login?: string): Identity
  space(user: string, teamId: string): { team: Space; me: Member }
  touch(team: string): void
  sync(user: string, team: string, stamp?: string): { changed: boolean }
  write(team: Space): void
  audit(teamId: string, event: Audit): void
  draftRuns(teamId: string, agentId: string, limit?: number): Run[]
  today(teamId: string): number
  saveRun(teamId: string, run: Run): void
  finishRun(teamId: string, run: Run): Promise<void>
}
