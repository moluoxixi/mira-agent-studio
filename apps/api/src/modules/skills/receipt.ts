import type { Store } from '../../infrastructure/storage/store.ts'
import type { Action, Space } from '@mira/domain/types'
import { required, text, fingerprint } from '@mira/runner/guards'
import { resources } from '../skills/skills.ts'
export function consumeReceipt(store: Store, team: Space, user: string, input: Action) {
  const { op } = input
  let origin: string | undefined
  if (op === 'skill.save' && input.receipt) {
    const proof = required(
      store.db
        .prepare('SELECT hash,origin FROM skillReceipts WHERE id=? AND user=? AND team=? AND expires>?')
        .get(text(input.receipt), user, team.id, Date.now()),
      '来源凭证已过期，请重新导入',
    )
    const hash = fingerprint([
      text(input.slug),
      text(input.description, 1024),
      text(input.content, 8000),
      resources(input.files),
      ...(input.packageFiles?.length ? [input.packageFiles] : []),
      ...(input.manifest ? [input.manifest] : []),
    ])
    const [content, manifest] = String(proof.hash).split(':')
    const expected = input.manifest && manifest ? manifest : content
    origin = String(proof.origin) + (expected === hash ? '' : ' · 已修改')
    store.db.prepare('DELETE FROM skillReceipts WHERE id=?').run(input.receipt)
  }

  return origin
}
