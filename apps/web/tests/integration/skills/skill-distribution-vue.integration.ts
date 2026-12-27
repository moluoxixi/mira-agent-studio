import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

for (const filename of [
  'modules/resources/catalog/index.vue',
  'modules/resources/catalog/pages/platform/index.vue',
  'modules/resources/catalog/components/AssetShelf/index.vue',
  'modules/resources/skills/pages/platform/index.vue',
  'modules/resources/prompts/pages/platform/index.vue',
  'modules/resources/skills/components/SkillDistribution/index.vue',
  'modules/resources/skills/components/SkillDistributionDialog/index.vue',
  'components/BaseButton/index.vue',
]) {
  test('SEC-18 · 生产模板及事件处理器编译 ' + filename, () => {
    compileView(filename)
  })
}
