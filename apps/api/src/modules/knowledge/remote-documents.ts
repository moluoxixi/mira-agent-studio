import type { Store } from '../../infrastructure/storage/store.ts'
import type { Action } from '@mira/domain/types'
import { allow, check, required, text } from '@mira/runner/guards'
import { libraryScope } from './library-access.ts'
import { ragflowData } from './ragflow-data.ts'

export async function browseRemote(
  store: Store,
  user: string,
  x: Action,
  signal: AbortSignal,
  confirm: () => void,
) {
  function checkAccess() {
    confirm()
    const { team } = store.space(user, x.team)
    const s = required(team.services.find((s) => s.id === x.id))
    allow(
      !s.homeTeam && s.type === 'ragflow' && !s.index && !libraryScope(team, s, [user], 'read'),
      '需要整库核对权限',
    )
    const ep = required(store.registry.get(team.id, s.source), '来源已失效')
    check(x.at === s.at && s.policy?.revision === x.revision, '资料或授权已发生变化，请刷新', 409)
    return ep
  }
  const ep = checkAccess()
  const verify = () => allow(checkAccess().at === ep.at, '来源已变化')
  const remote = await ragflowData(ep, signal, verify)
  const documents = await remote.documents()
  verify()
  if (x.op === 'remoteList') return documents
  const id = text(x.doc, 128)
  const doc = required(
    documents.find((d) => d.id === id && d.state === 'ready'),
    '来源文档尚未完成解析',
  )
  const parts = await remote.chunks(doc.id, true)
  check(parts.length && (!doc.chunks || doc.chunks === parts.length), '解析片段尚不可读，请稍后刷新')
  verify()
  return { doc, parts }
}
