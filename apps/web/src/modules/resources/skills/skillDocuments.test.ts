import assert from 'node:assert/strict'
import test from 'node:test'
import { zipSync, strToU8 } from 'fflate'
import { fileIssue } from './documentBytes.ts'
import { addResources, importResources, openSkillFile, openSkillFolder } from './skillDocuments.ts'

const md = '---\nname: handoff\ndescription: 核对交接内容\n---\n\n请查阅 references/说明.md'
const original = [{ name: 'references/说明.md', text: '原稿' }]
function item(path: string, content: string | Uint8Array<ArrayBuffer> = '正文') {
  const file = new File([content], path.split('/').at(-1)!)
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}

test('同一技能单独导入 SKILL.md 保留配套文件，切换标识时标出将移除的文件', async () => {
  const source = await openSkillFile(item('SKILL.md', md))
  assert.equal(source.skill.slug, 'handoff')
  assert.equal(source.files, undefined)
  for (const slug of ['handoff', '']) {
    assert.deepEqual(importResources(original, source, slug), { files: original, replaced: [] })
  }
  assert.deepEqual(importResources(original, source, 'other'), { files: [], replaced: original })
  assert.equal(original[0].text, '原稿')
})

test('ZIP 或文件夹是完整版本，明确列出将覆盖和移除的文件，保留未变条目', async () => {
  const bytes = new Uint8Array(
    zipSync({
      'SKILL.md': strToU8(md),
      'references/说明.md': strToU8('新稿'),
      'assets/示例.csv': strToU8('编号,姓名'),
      'scripts/demo.js': strToU8('ignore'),
    }),
  )
  const source = await openSkillFile(item('demo.ZIP', bytes))
  assert.equal(source.ignored, 0)
  assert.deepEqual(source.packageFiles, [{ name: 'scripts/demo.js', text: 'ignore' }])
  const removed = { name: 'assets/旧.txt', text: '不再使用' }
  const expected = { name: 'assets/示例.csv', text: '编号,姓名' }
  const result = importResources([...original, expected, removed], source, 'handoff')
  assert.deepEqual(result.replaced, [...original, removed])
  assert.deepEqual(result.files, [
    { name: 'references/说明.md', text: '新稿' },
    expected,
    { name: 'scripts/demo.js', text: 'ignore' },
  ])
  const empty = await openSkillFolder([item('demo/SKILL.md', md)])
  assert.deepEqual(importResources(original, empty, 'handoff'), { files: [], replaced: original })
})

test('文件夹保留脚本、嵌套目录和图片，仅直接参考文本可提供给模型，跳过其他来源', async () => {
  const file = item('demo/SKILL.md', md)
  const contents = await openSkillFolder([
    file,
    item('demo/references/说明.md', ' 原稿 '),
    item('demo/assets/中文.csv', '1,2'),
    item('demo/scripts/work.js'),
    item('demo/references/sub/a.md'),
    item('other/assets/old.csv'),
    item('demo/logo.png'),
  ])
  assert.equal(contents.ignored, 1)
  assert.deepEqual(contents.packageFiles, [
    { name: 'scripts/work.js', text: '正文' },
    { name: 'references/sub/a.md', text: '正文' },
    { name: 'logo.png', encoding: 'base64', data: Buffer.from('正文').toString('base64') },
  ])
  assert.deepEqual(contents.files, [
    { name: 'references/说明.md', text: ' 原稿 ' },
    { name: 'assets/中文.csv', text: '1,2' },
  ])
  await assert.rejects(openSkillFolder([file, item('other/SKILL.md', md)]), /一份 SKILL.md/)
  await assert.rejects(openSkillFolder([item('demo/other/SKILL.md', md)]), /一份 SKILL.md/)
})

test('追加配套文件按批次校验，重名、空白、无效编码或格式错误均保留草稿', async () => {
  const first = { name: 'assets/a.txt', file: item('a.txt', '新内容') }
  const cases = [
    { name: 'references/说明.md', file: item('说明.md'), reason: /同名/ },
    { name: 'assets/a.txt', file: item('a.txt'), reason: /同名/ },
    { name: 'assets/note.md', file: item('note.md', '   '), reason: /有效文本/ },
    { name: 'assets/编码.txt', file: item('编码.txt', new Uint8Array([255])), reason: /UTF-8/ },
    { name: 'scripts/.env', file: item('.env'), reason: /路径/ },
    { name: 'assets/../a.txt', file: item('a.txt'), reason: /路径/ },
  ]
  for (const c of cases) await assert.rejects(addResources(original, [first, c]), c.reason)
  const result = await addResources(original, [first])
  assert.deepEqual(result, [...original, { name: first.name, text: '新内容' }])
  assert.deepEqual(original, [{ name: 'references/说明.md', text: '原稿' }])
})

test('配套文件与服务端采用同样的数量、单篇和总字数上限', async () => {
  const doc = (i: number, length: number) => ({ name: 'references/' + i + '.md', text: '字'.repeat(length) })
  assert.equal(fileIssue([doc(0, 12000), doc(1, 4000)]), '')
  assert.match(fileIssue([doc(0, 12001)]), /12000/)
  assert.match(fileIssue([doc(0, 12000), doc(1, 4001)]), /16000/)
  const twelve = Array.from({ length: 12 }, (_, i) => doc(i, 1))
  assert.equal(fileIssue(twelve), '')
  await assert.rejects(addResources(twelve, [{ name: 'assets/extra.txt', file: item('extra.txt') }]), /12 份/)
  await assert.rejects(openSkillFile(item('SKILL.md', 'x'.repeat(65537))), /大小限制/)
  await assert.rejects(openSkillFile(item('demo.zip', 'x'.repeat(512 * 1024 + 1))), /512 KB/)
})
