import { installFiles } from '../../infrastructure/storage/schema.ts'
import { filesQueries } from './repository.generated.ts'
import type { Connection } from '../../infrastructure/storage/repository.ts'
import { allow, check, digest } from '@mira/runner/guards'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { ResourceFile } from '@mira/contracts/files'

export type Asset = {
  id: string
  team: string
  actor: string
  kind: 'attachment' | 'document' | 'export'
  target: string
  scope: string
  slot: number
  name: string
  media: string
  size: number
  hash: string
  textHash: string
  login: string
  created: number
  expires: number
}

export function initFiles(db: Connection) {
  // Binary objects have their own lifecycle. No bytes or bucket paths enter a
  // job, a prompt, the projection, or the sync/polling API.
  installFiles(db)
}
export function expireFiles(db: Connection, now = Date.now()) {
  filesQueries(db).removeFileAssets({ expires: now })
}
export function assetFor(
  db: Connection,
  team: string,
  actor: string,
  kind: Asset['kind'],
  target: string,
  scope: string,
  slot: number,
) {
  return filesQueries(db).getFileAssetsByTeamActorKind({
    team,
    actor,
    kind,
    target,
    scope,
    slot,
    expires: Date.now(),
  }) as Asset | undefined
}
// Replaying a nonce may supply either the bound ticket or a new upload with
// identical bytes. Equal extracted text alone cannot identify a binary file.
export function verifyOriginalsOnReplay(
  store: Workspace,
  team: string,
  actor: string,
  login: string | undefined,
  job: string | undefined,
  files: unknown,
) {
  if (!Array.isArray(files) || !files.length || !store.control?.info().objects) return
  check(job && files.length <= 4, '请核对原申请', 409)
  for (const [slot, file] of files.entries()) {
    const bound = assetFor(store.db, team, actor, 'attachment', job, '', slot)
    const id = file?.upload
    if (id === bound?.id) continue
    const staged =
      typeof id === 'string' &&
      login &&
      filesQueries(store.db).getFileAssetsByIdTeamActor({ id, team, actor, login, expires: Date.now() })
    check(
      bound &&
        staged &&
        bound.hash === staged.hash &&
        bound.name === staged.name &&
        bound.textHash === staged.textHash,
      '该请求已受理，原件与之前不同，请核对原申请',
      409,
    )
  }
}
export function claim(
  store: Workspace,
  id: unknown,
  team: string,
  actor: string,
  login: string | undefined,
  kind: 'attachment' | 'document',
  target: string,
  scope: string,
  slot: number,
  file: ResourceFile,
) {
  if (id === undefined) return false
  check(typeof id === 'string' && login && store.control?.info().objects, '原件上传信息无效')
  const f = filesQueries(store.db).getFileAssetsByIdTeamActorForClaim({
    id,
    team,
    actor,
    login,
    kind,
    expires: Date.now(),
  }) as Asset | undefined
  allow(
    f && f.textHash === digest(file.text.trim()) && (kind === 'document' || f.name === file.name),
    '原件过期或与本次提交不匹配，请重新添加',
  )
  filesQueries(store.db).updateFileAssetsTargetScopeById({ target, scope, slot, id })
  return true
}
