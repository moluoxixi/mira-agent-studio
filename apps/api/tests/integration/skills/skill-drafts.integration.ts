import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture, denied } from '../../helpers/workspace.ts'
import { skillDrafts } from '../../../src/modules/skills/drafts.ts'
import { readSkillFiles } from '../../../src/modules/skills/package-files.ts'
import { exportSkill } from '@mira/domain/skill'

const identity = { name: '交接复核', slug: 'shift-review' }
const body = { description: '交接复核时使用', content: '逐项核对交接记录，列出缺失项。' }
const manifest = exportSkill(identity, body)
const files = [
  { name: 'scripts/check.py', text: 'print("sample")' },
  { name: 'assets/example.bin', encoding: 'base64', data: 'AQID' },
]
const draft = { op: 'save', ...identity, manifest, files }
const publish = {
  op: 'skill.save',
  ...identity,
  ...body,
  manifest,
  files: [],
  packageFiles: files,
  scope: 'personal',
  note: '首版复核说明',
}

test('个人草稿允许不完整的说明，只向本人返回明细，跨团队与并发修改均受到限制', (t) => {
  const { db, team, user, invite, other, state } = fixture(t)
  const editor = invite('editor')
  assert.throws(() => skillDrafts(db, invite('member'), { ...draft, team }), denied)
  const first = skillDrafts(db, user, { team, ...draft, manifest: '---\n未完成' }).summary!
  assert.ok(first.id)
  assert.equal(first.description, '')
  const open = { op: 'open', team, id: first.id }
  assert.deepEqual(skillDrafts(db, user, { team, op: 'list' }).drafts, [first])
  assert.equal(JSON.stringify(first).includes('check.py'), false)
  assert.deepEqual(skillDrafts(db, editor, { team, op: 'list' }).drafts, [])
  assert.throws(() => skillDrafts(db, editor, open))
  assert.throws(() => skillDrafts(db, user, { ...open, team: other }))
  assert.equal(JSON.stringify(state()).includes(first.id), false)
  const edit = { ...draft, team, id: first.id, at: first.at }
  const second = skillDrafts(db, user, edit).summary!
  assert.ok(second.at > first.at)
  assert.throws(() => skillDrafts(db, user, edit), /变更/)
  assert.throws(() => skillDrafts(db, user, { ...open, op: 'discard', at: first.at }), /变更/)
  assert.deepEqual(skillDrafts(db, user, open).draft?.files, files)
  assert.throws(() => skillDrafts(db, editor, { ...open, op: 'discard', at: second.at }))
  assert.equal(skillDrafts(db, user, { ...open, op: 'discard', at: second.at }).discarded, true)
  assert.throws(() => skillDrafts(db, user, open))
})

test('发布失败仍可取回文件，成功后才移除草稿，保留版本说明和原始字节', (t) => {
  const { db, team, user, act } = fixture(t)
  const first = skillDrafts(db, user, { team, ...draft }).summary!
  const open = { team, op: 'open', id: first.id }
  const ready = { ...publish, draftId: first.id, draftAt: first.at }
  assert.throws(() => act({ ...ready, draftAt: first.at - 1 }), /变更/)
  assert.throws(() => act({ ...ready, content: '修改后与说明不符' }), /不一致/)
  assert.deepEqual(skillDrafts(db, user, open).draft?.files, files)
  const id = act(ready)
  assert.throws(() => skillDrafts(db, user, open))
  const version = readSkillFiles(db, user, { team, id, op: 'version', v: 1 }).version!
  assert.equal(version.note, publish.note)
  assert.deepEqual(readSkillFiles(db, user, { team, id, op: 'export', v: 1 }).packageFiles, files)
  assert.throws(() => act(ready))
})

test('另一名编辑发布新版后，不会无声覆盖旧内容或丢掉个人草稿', (t) => {
  const { db, team, user, act, invite } = fixture(t)
  const editor = invite('editor')
  const common = { ...publish, scope: 'team' }
  const id = act(common, editor)
  const edit = { ...draft, team, source: id, base: 1 }
  const first = skillDrafts(db, editor, edit).summary!
  assert.throws(() => act({ ...common, draftId: first.id, draftAt: first.at }, editor), /不一致/)
  act({ ...common, id, v: 1, content: '新流程', manifest: undefined })
  assert.throws(() => skillDrafts(db, editor, { ...edit, id: first.id, at: first.at }), /新版本/)
  assert.throws(() => act({ ...common, id, v: 1, draftId: first.id, draftAt: first.at }, editor), /新版本/)
  assert.equal(skillDrafts(db, editor, { op: 'open', team, id: first.id }).draft?.manifest, manifest)
  assert.throws(
    () =>
      skillDrafts(db, user, {
        ...draft,
        team,
        source: id,
        base: 2,
        files: [{ name: '../hidden', text: 'x' }],
      }),
    /路径/,
  )
})

test('缺失包内链接时拒绝发布，用户补齐文件后可以发布', (t) => {
  const { act } = fixture(t)
  const content = '详见 [示例](assets/forms/review.json)'
  const review = { ...publish, content, manifest: exportSkill(identity, { ...body, content }) }
  assert.throws(() => act(review), /未找到的文件/)
  assert.ok(act({ ...review, packageFiles: [...files, { name: 'assets/forms/review.json', text: '{}' }] }))
})
test('撤销技能编辑权后，旧草稿也不能再查看或发布', (t) => {
  const { db, team, user, act, invite, a } = fixture(t)
  const editor = invite('editor')
  const common = { ...publish, scope: 'restricted', agentIds: [a.id] }
  const id = act({ ...common, grants: { read: [editor], edit: [editor] } })
  const first = skillDrafts(db, editor, { ...draft, team, source: id, base: 1 }).summary!
  act({ ...common, id, v: 1, confirmAccess: true }, user)
  assert.deepEqual(skillDrafts(db, editor, { op: 'list', team }).drafts, [])
  assert.throws(() => skillDrafts(db, editor, { op: 'open', team, id: first.id }), denied)
  assert.throws(() => act({ ...common, id, v: 1, draftId: first.id, draftAt: first.at }, editor), denied)
})
