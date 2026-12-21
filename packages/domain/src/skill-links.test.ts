import test from 'node:test'
import assert from 'node:assert/strict'
import { missingSkillFiles, packageLink, packageLinks } from './skill-links.ts'

test('主说明只检查技能包内的实际引用，略过外部网址、片段、行内代码及代码块', () => {
  const md = [
    '[表格](assets/表格.csv#例子)',
    '[说明](./references/note.md)',
    '[页内](#top)',
    '[网页](https://example.com/doc)',
    '`[示例](x.md)`',
    '~~~',
    '[样例](sample.md)',
    '~~~',
    '[遗漏](references/missing.md)',
  ].join('\n')
  assert.deepEqual(missingSkillFiles(md, [{ name: 'assets/表格.csv' }, { name: 'references/note.md' }]), [
    'references/missing.md',
  ])
  assert.equal(packageLink('references/a.md', '../assets/image.png'), 'assets/image.png')
  assert.equal(packageLink('SKILL.md', '../README.md'), undefined)
  assert.equal(packageLink('SKILL.md', '//example.com/x'), undefined)
  assert.equal(packageLink('SKILL.md', 'https://example.com'), undefined)
  assert.deepEqual(packageLinks('查阅 [a](a%20b.md) 或 [b](b.txt)'), [
    { text: '查阅 ' },
    { text: 'a', path: 'a b.md' },
    { text: ' 或 ' },
    { text: 'b', path: 'b.txt' },
  ])
})
