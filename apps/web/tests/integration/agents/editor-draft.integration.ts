import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import * as vue from 'vue'
import { releaseBindings, trialSummary } from '../../../src/modules/workbench/agent/release-details.ts'
import * as types from '@mira/domain/types'
import { visit, type Row } from '../../helpers/studio.ts'

async function editing(t: TestContext) {
  const ctx = visit(t, 'edit/first/A', {})
  const { state, studio, imports, mount, current } = ctx
  const saved = {
    ...types.emptyConfig('local'),
    name: '初版',
    prompt: '这是初版',
  }
  const first = Object.assign(state.value.team.agents[0], {
    rev: 1,
    draft: saved,
  })
  const active = vue.computed(() => state.value.team.agents.find((a) => a.id === current.value.split('/')[1]))
  let accept!: () => void
  const gate = new Promise<void>((resolve) => {
    accept = resolve
  })
  const pending: Row[] = []
  const dialogs: string[] = []
  Object.assign(studio, {
    active,
    show: (name: string) => dialogs.push(name),
    act: async (input: Row) => {
      pending.push(input)
      await gate
      if (pending.length > 1) {
        first.rev++
        first.draft = input.config
      }
      return first.id
    },
  })
  imports['modules/resources/skills/public'] = {
    skillBindingIssue: () => '',
  }
  imports['modules/workbench/agent/pages/editor/composables/useAgentDraft'] = ctx.read(
    'modules/workbench/agent/pages/editor/composables/useAgentDraft.ts',
  )
  const component = await mount('modules/workbench/agent/pages/editor/index')
  component.config.name = '改动一'
  await vue.nextTick()
  function finish(rev = 2) {
    first.draft = pending[0].config
    first.rev = rev
    accept()
  }
  return { ...ctx, component, first, pending, dialogs, finish }
}

test('保存期间继续输入时保留新内容，暂停基于旧稿的发布和试跑', async (t) => {
  const { component, dialogs, studio, pending, finish } = await editing(t)
  const release = component.release()
  component.config.name = '改动二'
  finish()
  await release
  assert.deepEqual(dialogs, [])
  assert.equal(studio.ui.dirty, true)
  assert.equal(component.config.name, '改动二')
  const result = await component.save(false)
  assert.equal(pending[1].rev, 2)
  assert.equal(pending[1].config.name, '改动二')
  assert.equal(result.rev, 3)
  await vue.nextTick()
  assert.equal(studio.ui.dirty, false)
})

test('保存回读之前团队又更新版本，不把后来的稿件当成自己的发布', async (t) => {
  const { component, dialogs, first, finish } = await editing(t)
  const release = component.release()
  finish(3)
  first.draft = { ...first.draft, name: '团队改动' }
  await release
  assert.deepEqual(dialogs, [])
  assert.equal(component.config.name, '改动一')
  assert.equal(component.conflict.value.latest.draft.name, '团队改动')
})

test('保存期间离开编辑页，不在其他页面弹出题库', async (t) => {
  const { component, current, dialogs, finish } = await editing(t)
  const open = component.openQualityChecks()
  current.value = 'home'
  finish()
  await open
  assert.deepEqual(dialogs, [])
})

test('库存查询示例默认要求本轮查询，不自动授权工具或知识库，普通角色保持可直接使用', async () => {
  const { starters, applyStarter } = await import('../../../src/modules/workbench/agent/starters.ts')
  const item = starters.find((s) => s.name === '库存查询助手')!
  const query = types.emptyConfig('local')
  query.name = '门店自行命名'
  applyStarter(query, item)
  assert.equal(query.requireLookup, true)
  assert.equal(query.name, '门店自行命名')
  assert.equal(query.starter, item.starter)
  assert.deepEqual(query.services, [])
  assert.equal(query.library, undefined)
  const editor = types.emptyConfig('local')
  applyStarter(editor, starters[0])
  assert.equal(editor.requireLookup, undefined)
})

test('发布核对显示角色、技能版本、MCP 实际来源与环境，完成次数不代表好评', () => {
  const cap = { id: 'stock', kind: 'tool', name: 'lookup', definition: 'V3' }
  const skill = { id: 's', name: '交接' }
  const tool = { service: 'svc', cap: 'stock', definition: 'V3' }
  const resources = {
    prompts: [{ id: 'p', name: '门店岗' }],
    skills: [skill],
    agents: [],
    services: [
      { id: 'svc', name: '原始工具', type: 'sample', capabilities: [cap], enabled: true, allowed: ['stock'] },
    ],
    mcpServers: [{ id: 'market', name: '门店服务', enabled: true, tools: [tool] }],
  } as unknown as types.Space
  const config = {
    ...types.emptyConfig('local'),
    soul: { id: 'p', v: 2 },
    skills: [{ id: 's', v: 4 }],
    services: [{ id: 'svc', caps: ['stock'], via: [{ id: 'stock', server: 'market', definition: 'V3' }] }],
  }
  const result = releaseBindings(resources, config)
  assert.equal(result['Soul 版本'], '门店岗 v2')
  assert.equal(result.Skills, '交接 v4')
  assert.equal(result.MCP, '门店服务 · lookup')
  assert.match(result.运行环境, /DSH/)
  tool.definition = 'V4'
  assert.match(releaseBindings(resources, config).MCP, /失效/)
  assert.deepEqual(trialSummary([{ rating: 'bad' }, { rating: 'good' }, {}]), {
    total: 3,
    good: 1,
    bad: 1,
    unrated: 1,
  })
})
