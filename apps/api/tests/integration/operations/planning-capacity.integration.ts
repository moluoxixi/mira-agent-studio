import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from '../../helpers/workspace.ts'
import { Program } from '../../../src/modules/operations/program.ts'

test('大工具目录始终是完整 JSON，调换顺序不漏项，查询定义不执行业务，换参数可复用只读工具', async (t) => {
  const { base } = fixture(t)
  const plan = new Program({ route: 'root', check() {}, origins: [], onStep() {}, team: () => base })
  let runs = 0
  const help = {
    type: 'object',
    properties: { sku: { type: 'string', description: '商品唯一条码'.repeat(60) } },
  }
  for (let i = 1; i <= 20; i++)
    plan.offers.push({
      id: 'T' + i,
      label: '库存查询' + i,
      kind: 'operation',
      help,
      binding: 'b' + i,
      repeatable: true,
      execute: async () => {
        runs++
        return [{ name: '回执', text: '结果'.repeat(2200) + '编号 0008' }]
      },
    })
  const options = (rounds = 5) => JSON.parse(plan.prompt('核对', rounds).split('可选能力 ')[1].split('\n')[0])
  assert.equal(options().length, 20)
  assert.equal(options().at(-1).id, 'T20')
  plan.offers.reverse()
  assert.equal(options().at(-1).id, 'T1')
  await plan.request({ action: 'call', id: 'describe', args: { id: 'T20' } })
  assert.equal(runs, 0)
  assert.deepEqual(options(4)[0].args, help)
  await plan.request({ action: 'call', id: 'T20', args: { sku: 'A' } })
  assert.ok(options(3).find((c: { id: string }) => c.id === 'T20'))
  await assert.rejects(plan.request({ action: 'call', id: 'T20', args: { sku: 'A' } }), /重复/)
  await plan.request({ action: 'call', id: 'T20', args: { sku: 'B' } })
  assert.equal(runs, 2)
  const result = plan.conversation('请核对库存', []).text
  const files = JSON.parse(result.split('\n')[1])
  assert.match(files[0].text, /已省略/)
  assert.match(files[0].text, /0008/)
  await assert.rejects(plan.request({ action: 'call', id: 'describe', args: { id: 'X' } }), /目录/)
})
test('长 Skill 可以分别保存，固定材料累计过长的 Agent 在试跑和发布前指出问题', async (t) => {
  const f = fixture(t)
  const skills = [1, 2, 3].map((i) => ({
    id: f.act({
      op: 'skill.save',
      scope: 'team',
      name: '核对' + i,
      slug: 'rules-' + i,
      description: '盘点',
      content: '请核实数量。'.repeat(1100),
    }),
    v: 1,
  }))
  const id = f.create({ skills })
  assert.throws(() => f.publish(id), /预计需要.*词元/)
  await assert.rejects(f.chat({ id, mode: 'draft' }), /预计需要.*词元/)
  assert.equal(f.received.length, 0)
})
