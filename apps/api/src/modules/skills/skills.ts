import { skillsQueries } from './repository.generated.ts'
import { checkManifest } from './package-files.ts'
import { importSkill } from '@mira/domain/skill'
import type { Workspace } from '../../infrastructure/storage/workspace.ts'
import type { Member } from '@mira/contracts/identity'
import { type Action, type Space, isEditor } from '@mira/domain/types'
import {
  digest,
  text,
  required,
  check,
  allow,
  uid,
  fingerprint,
  AppError,
  list,
  validateSkillText,
} from '../../domain/core.ts'
import { authorization } from '../connections/public.ts'
import { remoteSkills, teamSources } from '../mcp/public.ts'
import type { ResourceFile } from '@mira/contracts/files'

export function resources(value: unknown) {
  let n = 0
  const names = new Set<string>()
  const files = list(
    value || [],
    (f) => {
      const name = text(f.name, 140)
      check(
        /^(references|assets)\/[^\/\\:\0]+\.(txt|md|csv)$/i.test(name) && !name.includes('..'),
        '只接受 references、assets 下的文本资料',
      )
      check(!names.has(name), '支持文件不能同名')
      names.add(name)
      text(f.text, 12000)
      const body: string = f.text
      check(body.length <= 12000 && !body.includes('\0'), '参考资料需是 1 至 12000 字的有效文本')
      n += body.length
      return { name, text: body }
    },
    12,
  )
  check(n <= 16000, '附录合计最多 16000 字')
  return files
}
export async function importFromSource(store: Workspace, team: Space, me: Member, x: Action, login?: string) {
  allow(isEditor(me.role))
  const actor = store.identity(me.id, team.id, undefined, login)
  const git = store.registry.list(team.id).filter((e) => e.kind === 'skill' && e.enabled)
  const mcp = teamSources(team.id, store.registry.sources(team.id)).filter(
    (s) =>
      s.type === 'http' &&
      team.services.some((t) => t.source === s.id && t.enabled && t.offersSkills && t.allowSkills),
  )
  if (x.op === 'list')
    return {
      sources: [
        ...git.map((s) => ({ id: s.id, name: s.name, kind: 'git' })),
        ...mcp.map((s) => ({ id: s.id, name: s.name, kind: 'mcp' })),
      ],
    }
  const endpoint = store.registry.get(team.id, text(x.source))
  const recheck = () => {
    const current = store.space(me.id, team.id)
    allow(isEditor(current.me.role) && current.me.access === me.access, '成员权限已变更')
    if (login)
      allow(
        skillsQueries(store.db).hasSessionsByDigestUser({ digest: login, user: me.id, expires: Date.now() }),
        '请重新登录',
      )
    const latest = store.registry.get(team.id, x.source)
    allow(latest?.at === endpoint?.at, '来源连接已调整，请重新导入')
    if (endpoint?.kind !== 'skill')
      allow(
        current.team.services.some(
          (s) => s.source === x.source && s.enabled && s.offersSkills && s.allowSkills,
        ),
        'Skill 导入授权已变更',
      )
  }
  let markdown = '',
    origin = '',
    files: ResourceFile[] = []
  if (endpoint?.kind === 'skill') {
    const signal = AbortSignal.timeout(10000)
    const res = await fetch(endpoint.url, {
      signal,
      redirect: 'error',
      headers: await authorization(endpoint, actor, signal),
    })
    check(res.ok && res.body, '未能读取 Git 原始文件，请管理员检查地址与权限')
    const chunks: Buffer[] = []
    let n = 0
    for await (const part of res.body as any) {
      n += part.length
      check(n <= 64000, 'SKILL.md 太大')
      chunks.push(part)
    }
    markdown = Buffer.concat(chunks).toString('utf8')
    recheck()
    origin = 'Git · ' + endpoint.name + ' / ' + endpoint.id + ' · SHA-256 ' + digest(markdown)
  } else {
    const source = required(
      mcp.find((s) => s.id === x.source),
      '此来源未启用',
    )
    const pack = await remoteSkills(source, actor, endpoint, x.uri ? text(x.uri, 512) : undefined)
    recheck()
    if (pack.list) return pack
    markdown = required(pack.markdown)
    files = resources(pack.files).map((f) => ({ ...f, text: f.text.trim() }))
    origin =
      'MCP · ' + source.name + ' / ' + source.id + ' / ' + text(x.uri, 512) + ' · SHA-256 ' + digest(markdown)
  }
  let skill
  try {
    skill = importSkill(markdown)
  } catch (e) {
    throw new AppError(e instanceof Error ? e.message : 'Skill 文件格式错误')
  }
  validateSkillText({ ...skill, files }, skill.name)
  checkManifest(markdown, skill.slug, skill.description, skill.content)
  const receipt = uid()
  // A legacy client submits only the parsed instructions. A client retaining
  // SKILL.md must also match its original bytes, including front matter.
  const base = [skill.slug, skill.description, skill.content, files]
  const hash = fingerprint(base) + ':' + fingerprint([...base, markdown])
  skillsQueries(store.db).removeSkillReceipts({ expires: Date.now() })
  skillsQueries(store.db).addSkillReceipts({
    id: receipt,
    user: me.id,
    team: team.id,
    hash,
    origin,
    expires: Date.now() + 1800000,
  })
  return { skill, files, receipt, manifest: markdown }
}
