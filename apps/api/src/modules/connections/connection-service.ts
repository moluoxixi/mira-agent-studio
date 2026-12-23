import { permitted } from '../identity/public.ts'
import { check, allow, required, text } from '@mira/runner/guards'
import { isEditor, type Action } from '@mira/domain/types'
import { remoteCard } from '../../protocols/public.ts'
import { targets } from './registry.ts'
import { searchLibrary } from '../knowledge/public.ts'
import { importFromSource } from '../skills/public.ts'
import type { DiscoverService } from '../mcp/public.ts'
import type { ModelProbe } from '../models/public.ts'
import type { Runner } from '@mira/runner/sandbox'
import type { Runtime } from '../runtime/public.ts'
import type { Store } from '../../infrastructure/storage/store.ts'

export async function connections(
  store: Store,
  runtime: Runtime,
  sandbox: Runner | undefined,
  user: string,
  input: Action,
  login: string,
  signal: AbortSignal,
  valid: () => boolean,
  probeModel: ModelProbe,
  discover: DiscoverService,
) {
  const { team, me } = store.space(user, input.team)
  const actor = store.identity(user, team.id, undefined, login)
  allow(isEditor(me.role))
  allow(permitted(me, input.team, 'connector', 'manage', store.registry.operator(user), team.id))
  if (input.op === 'list') return { connections: store.registry.list(team.id), targets: targets() }
  check(input.op === 'test')
  const ep = required(store.registry.get(team.id, text(input.id)), '此连接已停用')
  if (ep.kind === 'skill') {
    const imported = await importFromSource(store, team, me, { source: ep.id, op: 'get' }, login)
    check('skill' in imported && imported.skill)
    return { message: '已读取 ' + imported.skill.slug }
  }
  if (ep.kind === 'ragflow' || ep.kind === 'knowledge-api') {
    check(!store.enterprise, '请在「知识库」中验证企业连接。', 409)
    const source = team.services.find((s) =>
      s.index?.active
        ? s.index.source === ep.id
        : (s.type === 'ragflow' || s.type === 'external') && s.source === ep.id,
    )
    allow(source, '请先在知识库中接入此来源，并在业务权限和知识库中授予检索权')
    const items = await searchLibrary(store, team, source, actor, [user], '资料索引测试', signal, true, {
      check: () => allow(valid()),
    })
    return { message: '检索成功，返回 ' + items.length + ' 个片段' }
  }
  if (ep.kind === 'business')
    return { message: '已核对登记配置。业务接口没有通用探测操作，请在工具中心验证参数，再按授权试跑。' }
  if (ep.kind === 'mcp') {
    const s = await discover(team.id, ep.id, ep, actor)
    return { message: '连接正常，发现 ' + s.capabilities.length + ' 项能力' }
  }
  if (ep.kind === 'a2a') {
    const peer = await remoteCard(ep, actor, signal)
    return { message: '已读取 ' + peer.card.name + ' · ' + peer.card.version }
  }
  return probeModel(store, runtime, sandbox, user, team, me, ep, signal, valid)
}
