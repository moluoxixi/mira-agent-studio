import test from 'node:test'
import assert from 'node:assert/strict'
import { openSkillPackage } from './skillPackage.ts'
import { changes, packSnapshot } from './platformFiles.ts'

const manifest = '---\nname: stock\ndescription: 数量复核\n---\n核对台账\n'
const original = [
  { name: 'references/check.md', text: '步骤一' },
  { name: 'assets/old.csv', text: 'one,two' },
]
test('T06 | 仅提交变更和显式删除，保留未改文件，导出内容逐字节往返', () => {
  const changed = [original[0], { name: 'assets/templates/new.csv', text: '甲,乙\r\n' }]
  assert.deepEqual(changes(original, changed), { files: [changed[1]], deleted: ['assets/old.csv'] })
  assert.throws(() => changes(original, [...changed, { name: '../bad.txt', text: '无效' }]))
  assert.throws(() => changes(original, [...changed, { name: 'ASSETS/templates/new.csv', text: '重名' }]))
  const loaded = openSkillPackage(packSnapshot({ manifest, files: changed }))
  assert.equal(loaded.manifest, manifest)
  assert.deepEqual(
    [...(loaded.files || []), ...(loaded.packageFiles || [])].sort((a, b) => a.name.localeCompare(b.name)),
    [changed[1], changed[0]],
  )
})
