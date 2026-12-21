import test from 'node:test'
import assert from 'node:assert/strict'
import { markdownBlocks, tablePreview } from './previewBlocks.ts'

test('技能包 Markdown 预览只产生文本和本包链接，代码块内链接保持原文', () => {
  assert.deepEqual(
    markdownBlocks('# 概览\n1. [说明](./a.md)\n~~~\n[说明](./a.md)\n~~~\n<img src=x>', 'references/a.md'),
    [
      { level: 1, title: '概览' },
      { parts: [{ path: 'references/a.md', text: '说明' }], bullet: '1.' },
      { code: '[说明](./a.md)' },
      { parts: [{ text: '<img src=x>' }], bullet: '' },
    ],
  )
})
test('表格支持双引号、逗号和多行单元格，列不齐时退回源码', () => {
  assert.deepEqual(tablePreview('title,details\n"abc,def","A\nB"', ','), {
    table: [
      ['title', 'details'],
      ['abc,def', 'A\nB'],
    ],
    total: 2,
  })
  assert.equal(tablePreview('标题,说明\n单列', ','), undefined)
  assert.equal(tablePreview('a\n'.repeat(300), ',')?.table.length, 200)
})
