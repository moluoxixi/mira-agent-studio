import type { DatabaseSync } from 'node:sqlite'
import { AppError, allow, check, digest, text, uid } from '@mira/runner/guards'
import { maxFileBytes } from '../../infrastructure/objects/objects.ts'
import type { Store } from '../../infrastructure/storage/store.ts'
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
export const types: Record<string, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  md: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  txt: 'text/plain',
  log: 'text/plain',
  json: 'application/json',
}
export function initFiles(db: DatabaseSync) {
  // Binary objects have their own lifecycle. No bytes or bucket paths enter a
  // job, a prompt, the projection, or the sync/polling API.
  db.exec(`
   CREATE TABLE IF NOT EXISTS fileAssets(
     id TEXT PRIMARY KEY,team TEXT NOT NULL,actor TEXT NOT NULL,kind TEXT NOT NULL,
     target TEXT NOT NULL,scope TEXT NOT NULL,slot INTEGER NOT NULL,
     name TEXT NOT NULL,media TEXT NOT NULL,size INTEGER NOT NULL,hash TEXT NOT NULL,
     textHash TEXT NOT NULL,login TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL
   );
   CREATE UNIQUE INDEX IF NOT EXISTS file_owner ON fileAssets(team,kind,target,scope,slot,actor) WHERE target<>'';
   CREATE INDEX IF NOT EXISTS file_expiry ON fileAssets(expires) WHERE expires>0;
   CREATE TRIGGER IF NOT EXISTS remove_job_files AFTER DELETE ON jobs BEGIN
     DELETE FROM fileAssets WHERE team=OLD.team AND (
       (kind='attachment' AND target=OLD.id) OR (kind='export' AND target IN (OLD.id,OLD.session)));
   END;
   CREATE TRIGGER IF NOT EXISTS redact_job_files AFTER UPDATE OF body ON jobs BEGIN
     DELETE FROM fileAssets WHERE team=OLD.team AND (
       (kind='attachment' AND target=OLD.id AND coalesce(json_array_length(NEW.body,'$.files'),0)<=slot)
       OR (kind='export' AND target IN (OLD.id,OLD.session)));
   END;
   CREATE TRIGGER IF NOT EXISTS remove_document_file AFTER DELETE ON documents BEGIN
     DELETE FROM fileAssets WHERE team=OLD.team AND kind='document' AND scope=OLD.service
       AND target=OLD.doc AND slot=OLD.v;
   END;
   CREATE TRIGGER IF NOT EXISTS remove_session_export AFTER DELETE ON conversations BEGIN
     DELETE FROM fileAssets WHERE team=OLD.team AND kind='export' AND target=OLD.id;
   END;
   CREATE TRIGGER IF NOT EXISTS revoke_pending_uploads AFTER DELETE ON sessions BEGIN
     DELETE FROM fileAssets WHERE login=OLD.digest AND target='';
   END;
  `)
}
export function expireFiles(db: DatabaseSync, now = Date.now()) {
  db.prepare('DELETE FROM fileAssets WHERE expires>0 AND expires<=?').run(now)
}
export function saveAsset(db: DatabaseSync, f: Asset) {
  db.prepare('INSERT INTO fileAssets VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    f.id,
    f.team,
    f.actor,
    f.kind,
    f.target,
    f.scope,
    f.slot,
    f.name,
    f.media,
    f.size,
    f.hash,
    f.textHash,
    f.login,
    f.created,
    f.expires,
  )
}
export function assetFor(
  db: DatabaseSync,
  team: string,
  actor: string,
  kind: Asset['kind'],
  target: string,
  scope: string,
  slot: number,
) {
  return db
    .prepare(
      'SELECT * FROM fileAssets WHERE team=? AND actor=? AND kind=? AND target=? AND scope=? AND slot=? AND (expires=0 OR expires>?)',
    )
    .get(team, actor, kind, target, scope, slot, Date.now()) as Asset | undefined
}
// Replaying a nonce may supply either the bound ticket or a new upload with
// identical bytes. Equal extracted text alone cannot identify a binary file.
export function verifyOriginalsOnReplay(
  store: Store,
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
      store.db
        .prepare(
          "SELECT hash,name,textHash FROM fileAssets WHERE id=? AND team=? AND actor=? AND login=? AND kind='attachment' AND target='' AND expires>?",
        )
        .get(id, team, actor, login, Date.now())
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
  store: Store,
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
  const f = store.db
    .prepare(
      "SELECT * FROM fileAssets WHERE id=? AND team=? AND actor=? AND login=? AND kind=? AND target='' AND expires>?",
    )
    .get(id, team, actor, login, kind, Date.now()) as Asset | undefined
  allow(
    f && f.textHash === digest(file.text.trim()) && (kind === 'document' || f.name === file.name),
    '原件过期或与本次提交不匹配，请重新添加',
  )
  store.db
    .prepare("UPDATE fileAssets SET target=?,scope=?,slot=?,login='',expires=0 WHERE id=?")
    .run(target, scope, slot, id)
  return true
}
const pending = new WeakMap<Store, Map<string, number>>()
type IncomingFile = {
  team: string
  actor: string
  login: string
  name: string
  size: number
  kind: string
  textHash: string
}

export async function uploadFile(
  store: Store,
  input: IncomingFile,
  source: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
  valid: () => void,
) {
  const { actor, login, kind, size, textHash } = input
  const team = text(input.team)
  const control = store.control
  check(control?.info().objects, '此部署只保存提取文字', 409)
  check(kind === 'attachment' || kind === 'document')
  const authorize = () => {
    valid()
    const { me } = store.space(actor, team)
    allow(!me.digital && (kind === 'attachment' || me.role === 'owner'))
  }
  authorize()
  const name = text(input.name, 120),
    ext = name.split('.').pop()!.toLowerCase()
  check(!/[\\/\x00-\x1f\x7f]/.test(name) && name.includes('.') && Object.hasOwn(types, ext), '文件格式不支持')
  check(Number.isSafeInteger(size) && size > 0 && size <= maxFileBytes, '每份原件限 10 MiB', 413)
  check(/^[0-9a-f]{64}$/.test(textHash), '缺少提取文字校验值')
  const active = pending.get(store) || new Map<string, number>()
  pending.set(store, active)
  const key = actor + '/' + kind
  const n = active.get(key) || 0
  expireFiles(store.db)
  const waiting = store.db
    .prepare("SELECT COUNT(*) AS n FROM fileAssets WHERE actor=? AND kind=? AND target=''")
    .get(actor, kind)
  check(
    Number(waiting?.n) + n < (kind === 'attachment' ? 4 : 16),
    '未提交的原件过多，请完成提交或等待 15 分钟后重试',
    429,
  )
  active.set(key, n + 1)
  const id = uid()
  try {
    const hash = await control.upload(team, id, source, size, signal)
    signal.throwIfAborted()
    authorize()
    const created = Date.now()
    saveAsset(store.db, {
      id,
      team,
      actor,
      kind,
      target: '',
      scope: '',
      slot: 0,
      name,
      media: types[ext],
      size,
      hash,
      textHash,
      login,
      created,
      expires: created + 900000,
    })
    await control.flush()
    signal.throwIfAborted()
    authorize()
    return { upload: id }
  } catch (error) {
    const removed = store.db.prepare("DELETE FROM fileAssets WHERE id=? AND target=''").run(id)
    if (removed.changes && control.info().online) await control.flush()
    await control.discard(team, id)
    if (error instanceof AppError) throw error
    throw new AppError('未能保存原件，请重新上传', 503)
  } finally {
    const count = active.get(key)! - 1
    if (count) active.set(key, count)
    else active.delete(key)
  }
}
