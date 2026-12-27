import { qualityQueries } from './repository.generated.ts'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import { parse } from '../../infrastructure/storage/row.ts'
import type { Run, Action } from '@mira/domain/types'
import { allow, check, required, text } from '@mira/runner/guards'

export function rateRun(store: Workspace, user: string, team: string, input: Action) {
  const run = parse<Run>(required(qualityQueries(store.db).getRunsBodyByTeamId({ team, id: text(input.id) })))
  allow(run.user === user && run.status === 'done')
  check(['good', 'bad', ''].includes(input.rating))
  run.rating = input.rating || undefined
  store.saveRun(team, run)
}
