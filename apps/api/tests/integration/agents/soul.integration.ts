import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../../helpers/workspace.ts'
import { liveOf } from '@mira/domain/types'

test('团队 Soul 固定版本与正文一致，发布后更新或移除角色来源不改变 Agent 指令', async (t) => {
  const { act, state, create, publish, invite, chat } = fixture(t)
  const prompt = '仅回答当前材料中的事实。'
  const input = { op: 'prompt.save', name: '资料复核', body: prompt, scope: 'team' }
  const source = act(input)
  const choice = { id: source, v: 1 }
  const id = create({ prompt, soul: choice })
  const get = () => state().team.agents.find((a) => a.id === id)!
  publish(id)
  act({ ...input, id: source, v: 1, body: '第二版说明' })
  assert.deepEqual(get().draft.soul, choice)
  assert.equal(liveOf(get())!.config.prompt, prompt)
  assert.throws(() => create({ soul: { ...choice, v: 2 }, prompt }), /Soul/)
  assert.throws(() => create({ soul: choice, prompt: '其他正文' }), /Soul/)
  const member = invite('member')
  const projected = state(member).team.agents.find((a) => a.id === id)!.draft
  assert.equal(projected.prompt, '')
  assert.equal(projected.soul, undefined)
  act({ op: 'prompt.delete', id: source, v: 2 })
  await chat({ id, text: '核对资料' })
  const a = get()
  act({ op: 'agent.save', id, rev: a.rev, config: { ...a.draft, description: '修改说明' } })
  assert.equal(get().draft.prompt, prompt)
  assert.equal(get().draft.soul, undefined)
  assert.equal(liveOf(get())!.config.prompt, prompt)
})
test('个人 Soul 不能冒充团队来源，个人正文可主动复制为自定义角色', (t) => {
  const { act, create, invite } = fixture(t)
  const body = '请用简短的句子。'
  const id = act({ op: 'prompt.save', name: '我的风格', body, scope: 'personal' })
  const editor = invite('editor')
  assert.throws(() => create({ prompt: body, soul: { id, v: 1 } }, editor), /Soul/)
  assert.ok(create({ prompt: body }))
})
