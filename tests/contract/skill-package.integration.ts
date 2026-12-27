import assert from 'node:assert/strict'
import test from 'node:test'
import { unzipSync, zipSync, strToU8 } from 'fflate'
import { exportSkill } from '@mira/domain/skill'
import { packSnapshot } from '../../apps/web/src/modules/resources/skills/platformFiles.ts'
import { openSkillPackage } from '../../apps/web/src/modules/resources/skills/skillPackage.ts'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'

test('技能包导出后可再导入，保留文字附录，拒绝歧义清单并忽略程序文件', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.db.close())
  const skill = store.state(store.onboard().user).team.skills[0]
  const files = [
    { name: 'references/凭证.md', text: '门店凭证' },
    { name: 'assets/示例.csv', text: '编号,姓名\n001,小张' },
  ]
  const version = { ...skill.versions[0], files }
  const bytes = packSnapshot({
    manifest: exportSkill(skill, version),
    requirements: { schemaVersion: 1, vocabularyRevision: 1, confirmed: true, items: [] },
    files,
  })
  const parsed = openSkillPackage(bytes)
  assert.equal(parsed.skill.slug, skill.slug)
  assert.equal(parsed.skill.content, version.content)
  assert.deepEqual(parsed.files, files)
  assert.equal(parsed.ignored, 0)
  const markdown = unzipSync(bytes)['SKILL.md']
  const nested = openSkillPackage(
    zipSync({
      'demo/SKILL.md': markdown,
      'demo/assets/hello.md': strToU8('附录'),
      'demo/scripts/no.js': strToU8('ignore'),
      'demo/../outside.txt': strToU8('ignore'),
    }),
  )
  // The original document list must continue to exclude script content.
  assert.equal(nested.ignored, 1)
  assert.deepEqual(nested.packageFiles, [{ name: 'scripts/no.js', text: 'ignore' }])
  assert.ok(!JSON.stringify(nested.files).includes('ignore'))
  assert.deepEqual(nested.files, [{ name: 'assets/hello.md', text: '附录' }])
  assert.throws(
    () => openSkillPackage(zipSync({ 'one/SKILL.md': markdown, 'two/SKILL.md': markdown })),
    /一份 SKILL/,
  )
  assert.throws(
    () => openSkillPackage(zipSync({ 'SKILL.md': markdown, 'assets/large.md': strToU8('a'.repeat(70000)) })),
    /过长/,
  )
})
