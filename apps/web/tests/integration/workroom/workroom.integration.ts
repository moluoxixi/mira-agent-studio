import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import * as vue from 'vue'
import { visit, type Row, deferred } from '../../helpers/studio.ts'

test('工作台实时回答压过旧快照，重试同一任务会续订，旧连接和旧轮次均不能覆盖第二轮', async (t) => {
  const item = {
    id: 'job',
    attempt: 1,
    answer: '甲',
    files: [],
    status: 'running',
    updated: 1,
  }
  const list = {
    jobs: [item],
    items: [item],
    approvals: [],
    conversations: [{ id: 'chat1', agent: 'first' }],
  }
  const { mount, streams } = visit(t, 'chat/first/A/chat1', list)
  const page = await mount('modules/workbench/chat/index')
  const original = streams[0]
  original.receive.answer({ attempt: 1, updated: 3, offset: 1, text: '乙' })
  original.receive.answer({ attempt: 1, updated: 2, offset: 0, text: '迟到' })
  await page.load()
  assert.equal(page.tail.value.answer, '甲乙')
  assert.equal(page.tail.value.updated, 1)
  Object.assign(item, { attempt: 2, answer: '新', updated: 4 })
  original.receive.end()
  await setImmediate()
  assert.ok(original.signal.aborted)
  assert.equal(streams.length, 2)
  const retry = streams[1]
  assert.equal(retry.id, original.id)
  retry.receive.answer({ attempt: 2, updated: 5, offset: 1, text: '任务' })
  original.receive.answer({
    attempt: 2,
    updated: 6,
    offset: 0,
    text: '旧连接',
  })
  retry.receive.answer({ attempt: 1, updated: 7, offset: 0, text: '上一轮' })
  original.receive.revoked()
  assert.equal(page.tail.value.answer, '新任务')
  Object.assign(item, { withheld: true, answer: '', updated: 8 })
  await page.load()
  assert.ok(retry.signal.aborted)
  retry.receive.answer({
    attempt: 2,
    updated: 9,
    offset: 0,
    text: '撤权后的更新',
  })
  assert.equal(page.tail.value.answer, '')
})

for (const restart of [true, false])
  test(
    '等待首条回执时' + (restart ? '新开对话' : '修改输入') + '，旧任务只进入历史，不能跳走或抹去新草稿',
    async (t) => {
      const list = {
        jobs: [],
        items: [],
        approvals: [],
        conversations: [] as Row[],
      }
      const { mount, studio, current } = visit(t, 'chat/first/A', list)
      const page = await mount('modules/workbench/chat/index')
      const sent: Row[] = []
      const first = deferred<Row>()
      Object.assign(studio, {
        go: (path: string) => {
          current.value = path
        },
        api: async (_: string, input: Row) => {
          if (input.op !== 'send') return list
          sent.push(input)
          return sent.length === 1 ? first.promise : { session: 'next' }
        },
      })
      page.prompt.value = '第一项'
      await vue.nextTick()
      const pending = page.send()
      assert.equal(page.busy.value, true)
      if (restart) page.start()
      else page.prompt.value = '第二项'
      await vue.nextTick()
      list.conversations.push({ id: 'old', agent: 'first', title: '第一项' })
      first.resolve({ session: 'old' })
      await pending
      assert.equal(page.view.value.conversations[0].id, 'old')
      assert.equal(current.value, 'chat/first/A')
      assert.equal(page.prompt.value, restart ? '' : '第二项')
      assert.equal(studio.ui.dirty, !restart)
      if (restart) page.prompt.value = '第二项'
      await vue.nextTick()
      await page.send()
      assert.equal(current.value, 'chat/first/A/next')
      assert.equal(page.prompt.value, '')
      assert.equal(studio.ui.dirty, false)
      assert.deepEqual(
        sent.map((request) => request.text),
        ['第一项', '第二项'],
      )
      assert.notEqual(sent[0].nonce, sent[1].nonce)
    },
  )

test('新会话回执缺少标识时保留输入，提醒先核对已提交的任务', async (t) => {
  const list = { jobs: [], items: [], approvals: [], conversations: [] }
  const { mount, studio, current } = visit(t, 'chat/first/A', list)
  const page = await mount('modules/workbench/chat/index')
  const toast = t.mock.method(studio, 'toast')
  page.prompt.value = '交接清单'
  await vue.nextTick()
  await page.send()
  assert.equal(current.value, 'chat/first/A')
  assert.equal(page.prompt.value, '交接清单')
  assert.equal(studio.ui.dirty, true)
  assert.match(toast.mock.calls[0].arguments[0], /任务中心核对/)
})

test('新草稿不显示上一次已取消的附件错误，当前附件失败仍给出提示', async (t) => {
  const { mount, imports } = visit(t, 'chat/first/A', {
    jobs: [],
    items: [],
    approvals: [],
    conversations: [],
  })
  const page = await mount('modules/workbench/chat/index')
  const first = deferred<never>()
  imports['utils/files/extract'].extractFile = () => first.promise
  const pending = page.draft.addFiles([{ name: 'old.txt' }])
  page.start()
  first.reject(new Error('旧文件读取失败'))
  await pending
  imports['utils/files/extract'].extractFile = async () => {
    throw new Error('新文件读取失败')
  }
  await assert.rejects(page.draft.addFiles([{ name: 'new.txt' }]), /新文件读取失败/)
  assert.equal(page.reading.value, false)
})

test('读取附件时新建对话，不把迟到的提取结果加入下一份草稿', async (t) => {
  const { mount, imports, studio } = visit(t, 'chat/first/A', {
    jobs: [],
    items: [],
    approvals: [],
    conversations: [],
  })
  const extraction = deferred<Row>()
  imports['utils/files/extract'].extractFile = () => extraction.promise
  const page = await mount('modules/workbench/chat/index')
  const pending = page.draft.addFiles([{ name: 'first.txt' }])
  assert.equal(page.reading.value, true)
  page.reset()
  extraction.resolve({ name: 'first.txt', text: '旧对话的附件' })
  await pending
  await vue.nextTick()
  assert.deepEqual(page.files.value, [])
  assert.equal(page.reading.value, false)
  assert.equal(studio.ui.dirty, false)
})

test('对话工作台在任务内容撤权、对话消失或助手下线时收起详情，重新授权也不会自动弹出', async (t) => {
  const item = {
    id: 'one',
    answer: '交接内容',
    files: [],
    status: 'scheduled',
    withheld: false,
  }
  const list = {
    jobs: [item],
    approvals: [],
    items: [item],
    conversations: [{ id: 'chat1', agent: 'first' }],
  }
  const { state, mount } = visit(t, 'chat/first/A/chat1', list)
  const agent = {
    id: 'first',
    live: 1,
    releases: [{ v: 1, audience: 'team', config: { services: [] } }],
  }
  state.value.team.agents = [agent]
  const page = await mount('modules/workbench/chat/index')
  page.detail(item)
  await vue.nextTick()
  assert.equal(page.currentJob.value.id, item.id)
  item.withheld = true
  await page.load()
  assert.equal(page.modal.value, '')
  assert.equal(page.currentJob.value, undefined)
  item.withheld = false
  await page.load()
  assert.equal(page.modal.value, '')
  page.detail(item)
  await vue.nextTick()
  assert.equal(page.modal.value, 'trace')
  list.conversations = []
  list.items = []
  await page.load()
  assert.equal(page.modal.value, '')
  list.conversations = [{ id: 'chat1', agent: 'first' }]
  await page.load()
  page.rename()
  assert.equal(page.modal.value, 'rename')
  state.value.team.agents = []
  await vue.nextTick()
  assert.equal(page.modal.value, '')
})
