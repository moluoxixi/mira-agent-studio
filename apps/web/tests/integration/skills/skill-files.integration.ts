import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { reactive } from 'vue'
import * as skillLinks from '@mira/domain/skill-links'
import * as skillFiles from '@mira/domain/skill-files'
import * as manifest from '@mira/domain/skill'
import * as encoding from '../../../src/modules/resources/skills/documentBytes.ts'
import * as inspectProposal from '../../../src/modules/resources/skills/inspectProposal.ts'
import * as tree from '../../../src/modules/resources/skills/skillTree.ts'
import * as access from '@mira/domain/skill-access'
import * as documents from '../../../src/modules/resources/skills/skillDocuments.ts'
import type { ResourceFile } from '@mira/contracts/files'
import { useLatest } from '../../../src/composables/useLatest.ts'
import { deferred, visit, type Row } from '../../helpers/studio.ts'
import { compileView } from '../../helpers/vue.ts'

const parts = 'modules/resources/skills/components/'
const file = { name: 'references/流程.md', text: '复核清单' }
const skill = { slug: 'handoff', name: 'handoff', description: '核对交接', content: '交接步骤' }
function workspace(t: TestContext, right: 'owner' | 'read' | 'bind' = 'owner') {
  const ctx = visit(t, 'skills', {})
  const { state, imports, studio, read } = ctx
  Object.assign(studio.ui, { payload: { id: 's' } })
  Object.assign(studio, { member: () => '作者', close: () => {} })
  Object.assign(state.value.team, {
    members: [{ id: 'me', role: 'editor' }],
    skills: [
      {
        id: 's',
        name: '交接说明',
        slug: skill.slug,
        enabled: true,
        owner: right === 'owner' ? 'me' : 'other',
        scope: 'restricted',
        agentIds: ['first'],
        grants: right === 'owner' ? {} : { [right]: ['me'] },
        versions: [
          { ...skill, v: 1, files: [] },
          { ...skill, v: 2, files: [file] },
        ],
      },
    ],
  })
  imports['@mira/domain/skill-access'] = access
  imports['modules/resources/skills/skillAccess'] = read('modules/resources/skills/skillAccess.ts')
  imports['modules/resources/skills/skillDocuments'] = documents
  imports['composables/useLatest'] = { useLatest }
  imports['composables/useVisibleCheck'] = read('composables/useVisibleCheck.ts')
  imports['@mira/domain/skill-files'] = skillFiles
  imports['@mira/domain/skill-links'] = skillLinks
  imports['@mira/domain/skill'] = manifest
  imports['modules/resources/skills/documentBytes'] = encoding
  imports['modules/resources/skills/skillTree'] = tree
  imports['modules/resources/skills/inspectProposal'] = inspectProposal
  imports['modules/resources/skills/client'] = read('modules/resources/skills/client.ts')
  imports['modules/resources/skills/composables/useSkillDocuments'] = read(
    'modules/resources/skills/composables/useSkillDocuments.ts',
  )
  imports['modules/resources/skills/composables/useSkillAuthor'] = read(
    'modules/resources/skills/composables/useSkillAuthor.ts',
  )
  imports['modules/resources/skills/composables/useSkillAudience'] = read(
    'modules/resources/skills/composables/useSkillAudience.ts',
  )
  return ctx
}
const draft = () =>
  reactive({ example: false, lockedSlug: skill.slug, slug: skill.slug, files: [{ ...file }], revision: 0 })
test('Skill 表单、文件和卡片生产模板可编译', () => {
  for (const name of [
    'SkillForm',
    'SkillImports',
    'SkillFiles',
    'SkillFileTree',
    'SkillFileAdd',
    'SkillCard',
  ])
    compileView(parts + name + '/index.vue')
})

test('更新已有 Skill 只导入正文，穿过实际导入组件和表单后原配套文件仍随版本提交', async (t) => {
  const { mount, calls } = workspace(t)
  const form = await mount(parts + 'SkillForm/index')
  const imported = (_name: string, value: documents.SkillImport, files: ResourceFile[]) =>
    form.populate(value, files)
  const source = await mount(parts + 'SkillImports/index', draft(), imported)
  source.prepare({ skill: { ...skill, content: '第二版交接步骤' } })
  assert.equal(source.pending.value, undefined)
  assert.equal(form.why.value, '')
  await form.save()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].op, 'skill.save')
  assert.equal(calls[0].name, '交接说明')
  assert.equal(calls[0].v, 2)
  assert.equal(calls[0].content, '第二版交接步骤')
  assert.deepEqual(calls[0].files, [file])
})
test('导入整包必须先确认移除，取消、异名和不合规文件不会触发草稿替换', async (t) => {
  const { mount } = workspace(t)
  const events: unknown[][] = []
  const source = await mount(parts + 'SkillImports/index', draft(), (...args: unknown[]) => {
    events.push(args)
  })
  assert.throws(() => source.prepare({ skill: { ...skill, slug: 'different' } }), /handoff/)
  assert.throws(
    () => source.prepare({ skill, files: [{ name: 'scripts/../run.sh', text: 'invalid' }] }),
    /路径/,
  )
  source.prepare({ skill, files: [] })
  assert.deepEqual(source.pending.value.replaced, [file])
  source.pending.value = undefined
  assert.deepEqual(events, [])
  source.prepare({ skill, files: [], receipt: 'test-receipt' })
  const pending = source.pending.value
  source.accept(pending.incoming, pending.files)
  assert.deepEqual(events, [['imported', { skill, files: [], receipt: 'test-receipt' }, []]])
})
test('原团队 → 新团队 → 原团队、导入中继续输入和切换来源，不回填过期的技能包', async (t) => {
  const { mount, state } = workspace(t)
  const props = draft()
  const source = await mount(parts + 'SkillImports/index', props)
  for (const change of [
    () => {
      state.value.team.id = 'B'
      state.value.team.id = 'A'
    },
    () => {
      props.revision++
    },
    () => {
      source.source.value = 'new'
    },
  ]) {
    const gate = deferred<documents.SkillImport>()
    const reading = source.read(() => gate.promise)
    change()
    gate.resolve({ skill, files: [] })
    await reading
    assert.equal(source.pending.value, undefined)
  }
})
test('只读用户能在版本间切换但不能导出或提交，只绑定的用户不接收正文和文件', async (t) => {
  for (const right of ['read', 'bind'] as const) {
    const { mount, calls } = workspace(t, right)
    const form = await mount(parts + 'SkillForm/index')
    assert.equal(form.readable, right === 'read')
    assert.equal(form.downloadable, false)
    assert.equal(form.edit, false)
    assert.deepEqual(form.attachments.value, right === 'read' ? [file] : [])
    if (right === 'bind') assert.equal(form.selected.value, undefined)
    form.version.value = 1
    assert.deepEqual(form.attachments.value, [])
    await form.save()
    assert.deepEqual(calls, [])
  }
})
test('AI 文件格式检查复用 CSV 解析器，支持引号、换行和手动确认转换，保留源内容', async (t) => {
  const csv = (text: string) => ({ name: 'templates/check.csv', text })
  const { proposalIssue, suggestedCsv } = inspectProposal
  assert.equal(proposalIssue(csv('编号,名称\r\n001,"青松,商店"\n002,"两\n行"')), '')
  assert.match(proposalIssue(csv('编号,名称\n001,青松,商店')), /第 2 行/)
  assert.match(proposalIssue(csv('编号,名称\n001,"青松')), /引号/)
  assert.match(proposalIssue({ name: 'a.json', text: '{' }), /JSON/)
  assert.match(proposalIssue({ name: 'a.xlsx', text: '编号' }), /上传/)
  const input = csv('| 编号 | 名称 |\n|----|----|\n| 001 | 青松 |')
  assert.match(proposalIssue(input), /Markdown/)
  assert.equal(suggestedCsv({ ...input, text: input.text + '\n请核对' }), '')
  const { mount } = workspace(t)
  const props = reactive({
    existing: false,
    files: [] as Row[],
    hasContent: false,
    manifest: '',
    revision: 0,
  })
  const emitted: unknown[][] = []
  const panel = await mount(parts + 'SkillComposer/index', props, (...args: unknown[]) => {
    emitted.push(args)
  })
  panel.review({ ...skill, files: [{ ...input }] })
  assert.deepEqual(panel.include.value, ['SKILL.md'])
  const suggestion = panel.mainSource.value
  panel.mainSource.value = '尚未写完'
  panel.apply()
  assert.equal(emitted.length, 0)
  assert.match(panel.why.value, /SKILL.md/)
  panel.mainSource.value = suggestion.replace('交接步骤', '人工修订后的交接步骤')
  panel.selected.value = input.name
  panel.include.value.push(input.name)
  panel.apply()
  assert.equal(emitted.length, 0)
  panel.replaceText(panel.conversion.value)
  assert.match(input.text, /^\|/)
  assert.equal(panel.why.value, '')
  assert.equal(panel.merged.value[0].text, '"编号","名称"\r\n"001","青松"')
  props.files = [csv('保留手写草稿')]
  props.revision++
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(panel.include.value, ['SKILL.md'])
  panel.apply()
  assert.deepEqual(emitted[0][2], props.files)
  assert.match(String(emitted[0][4]), /人工修订后的交接步骤/)
})
test('Skill 窗口轮询不读文件，短暂断网保留草稿，撤回阅读权后清除文件并关闭窗口', async (t) => {
  const { studio, browser, mount } = workspace(t)
  let tick!: () => Promise<void>
  Object.assign(browser, {
    setInterval: (fn: () => Promise<void>) => {
      tick = fn
    },
  })
  let closed = 0,
    refreshes = 0,
    status = 503
  Object.assign(studio, {
    close: () => {
      closed++
    },
    refresh: async () => {
      refreshes++
    },
    api: async (route: string, params: Row) => {
      assert.equal(route, 'skillFiles')
      assert.equal(params.op, 'access')
      if (status) throw Object.assign(Error('无法读取'), { status })
      return { access: { edit: true, grant: true, export: false }, packageFiles: [] }
    },
  })
  const form = await mount(parts + 'SkillForm/index')
  form.content.value = '尚未提交'
  await tick()
  assert.equal(closed, 0)
  assert.match(form.accessNote.value, /保留/)
  assert.equal(form.content.value, '尚未提交')
  status = 0
  assert.equal(await form.checkAccess(), false)
  assert.equal(form.allowExport.value, false)
  assert.match(form.accessNote.value, /导出/)
  assert.equal(form.files.value[0].name, file.name)
  status = 403
  await tick()
  assert.equal(closed, 1)
  assert.equal(refreshes, 1)
  assert.equal(form.selected.value, undefined)
  assert.equal(form.content.value, '')
  assert.deepEqual(form.files.value, [])
})

test('旧 Skill 窗口的权限响应不能关闭后续打开的弹窗', async (t) => {
  const { studio, mount } = workspace(t)
  const pending = deferred<Row>()
  let closed = false
  Object.assign(studio, {
    close: () => {
      closed = true
    },
    api: () => pending.promise,
  })
  const form = await mount(parts + 'SkillForm/index')
  const waiting = form.checkAccess()
  Object.assign(studio.ui, { payload: { id: 'another' } })
  pending.reject(Object.assign(Error('无权阅读'), { status: 403 }))
  assert.equal(await waiting, false)
  assert.equal(closed, false)
})

test('历史版本请求乱序返回时，文件树、正文与当前版本保持一致，错误响应不沿用旧文件', async (t) => {
  const { state, studio, mount } = workspace(t, 'read')
  const { versions } = (state.value.team as Row).skills[0]
  const requests = [deferred<Row>(), deferred<Row>(), deferred<Row>()]
  const selected: number[] = []
  studio.api = async (name: string, params: Row) => {
    assert.equal(name, 'skillFiles')
    assert.equal(params.op, 'version')
    selected.push(params.v)
    return requests[selected.length - 1].promise
  }
  const revisions = versions.map((v: Row) => ({ ...v, content: '版本' + v.v }))
  for (const v of versions) Object.assign(v, { content: '', files: undefined, deferred: { inputTokens: 20 } })
  const form = await mount(parts + 'SkillForm/index')
  form.version.value = 1
  assert.equal(form.loading.value, true)
  requests[1].resolve({ version: revisions[0], packageFiles: [] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(form.manifest.value, /版本1/)
  requests[0].resolve({ version: revisions[1], packageFiles: [] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(form.manifest.value, /版本1/)
  assert.deepEqual(form.attachments.value, [])
  form.version.value = 2
  requests[2].resolve({ version: revisions[0], packageFiles: [] })
  await new Promise((resolve) => setImmediate(resolve))
  assert.match(form.problem.value, /重新加载/)
  assert.equal(form.selected.value, undefined)
  assert.deepEqual(selected, [2, 1, 2])
})

test('编辑、移除只产生新草稿，当前已保存的文件和无编辑权的操作保持不变', async (t) => {
  const { mount } = workspace(t)
  const files = [{ ...file }]
  const props = reactive({ files, edit: true, downloadAllowed: false })
  const events: Row[] = []
  const panel = await mount(parts + 'SkillFiles/index', props, (event: string, files: ResourceFile[]) => {
    events.push({ event, files })
  })
  panel.update(file.name, { target: { value: '本次修改' } })
  panel.remove(file.name)
  props.edit = false
  panel.update(file.name, { target: { value: '只读修改' } })
  panel.remove(file.name)
  assert.deepEqual(events, [
    { event: 'change', files: [{ ...file, text: '本次修改' }] },
    { event: 'change', files: [] },
  ])
  assert.deepEqual(files, [file])
})

test('无效源码可作草稿不可发布，重开后修复 YAML 再提交同一草稿', async (t) => {
  const { studio, mount, calls } = workspace(t)
  ;(studio.ui as Row).payload = {
    draft: {
      name: '交接说明',
      slug: 'handoff',
      id: 'd',
      at: 50,
      manifest: '---\nname: handoff',
      files: [file],
    },
  }
  const editor = await mount(parts + 'SkillForm/index')
  assert.ok(editor.rawIssue.value)
  await editor.save()
  assert.equal(calls.length, 0)
  assert.equal(editor.manifest.value, '---\nname: handoff')
  editor.readSource(manifest.exportSkill(skill, skill))
  assert.equal(editor.rawIssue.value, '')
  assert.equal(editor.dirty.value, true)
  await editor.save()
  assert.equal(calls[0].op, 'skill.save')
  assert.equal(calls[0].draftId, 'd')
  assert.equal(calls[0].draftAt, 50)
  assert.deepEqual(calls[0].files, [file])
})

test('已有草稿的旧底稿不会覆盖最新版本，手动核对后以新副本继续编辑', async (t) => {
  const { studio, mount, calls } = workspace(t)
  ;(studio.ui as Row).payload = {
    id: 's',
    draft: {
      name: '交接说明',
      slug: 'handoff',
      source: 's',
      base: 1,
      id: 'd',
      at: 42,
      manifest: manifest.exportSkill(skill, { ...skill, content: '个人变动' }),
      files: [],
    },
  }
  const editor = await mount(parts + 'SkillForm/index')
  assert.equal(editor.stale.value, true)
  assert.deepEqual(editor.changes.value, ['修改 SKILL.md', '移除 ' + file.name])
  await editor.save()
  assert.equal(calls.length, 0)
  editor.baseOnCurrent()
  await editor.save()
  assert.equal(calls[0].v, 2)
  assert.equal(calls[0].draftId, undefined)
  assert.equal(calls[0].content, '个人变动')
})
