import type { Store } from '../../infrastructure/storage/store.ts'
import { parse } from '../../infrastructure/storage/row.ts'
import type { Run, Action } from '@mira/domain/types'
import { allow, check, required, text } from '@mira/runner/guards'

export function rateRun(store: Store, user: string, team: string, input: Action) {
  const run = parse<Run>(
    required(store.db.prepare('SELECT body FROM runs WHERE team=? AND id=?').get(team, text(input.id))),
  )
  allow(run.user === user && run.status === 'done')
  check(['good', 'bad', ''].includes(input.rating))
  run.rating = input.rating || undefined
  store.saveRun(team, run)
}
