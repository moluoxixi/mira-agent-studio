import test from 'node:test'
import assert from 'node:assert/strict'
import { type Agent, emptyConfig } from '@mira/domain/types'
import { bindingCounts, useResourceFilter } from './useResources.ts'

test('同一 Agent 草稿与已发布版本各引用一次，只计一个绑定，历史版本不重复计入', () => {
  const config = (id: string) => ({
    ...emptyConfig('m'),
    skills: [{ id, v: 1 }],
    services: [{ id, caps: [] }],
  })
  const agents = ['one', 'two'].map((id): Agent => ({
    id,
    owner: 'me',
    created: 1,
    updated: 2,
    rev: 1,
    draft: config('a'),
    live: 2,
    releases: [
      { by: 'me', at: 1, note: '', audience: 'team', members: [], v: 1, config: config('expired') },
      {
        by: 'me',
        at: 2,
        note: '',
        audience: 'team',
        members: [],
        v: 2,
        config: config(id === 'one' ? 'a' : 'b'),
      },
    ],
  }))
  for (const kind of ['services', 'skills'] as const) {
    assert.deepEqual(
      [...bindingCounts(agents, kind)],
      [
        ['a', 2],
        ['b', 1],
      ],
    )
  }
})
test('服务与技能列表独立保留搜索与筛选，清空其中一个不会影响另一个', () => {
  const skill = useResourceFilter(),
    service = useResourceFilter()
  service.section.value = '已启用'
  skill.keyword.value = '  Mac  '
  assert.ok(skill.matches('MacBook'))
  assert.equal(skill.matches('手册'), false)
  skill.reset()
  assert.ok(skill.matches('手册'))
  assert.equal(service.section.value, '已启用')
})
