import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

for (const filename of [
  'features/catalog/pages/Catalog.vue',
  'features/skills/components/SkillDistribution.vue',
  'features/skills/components/SkillDistributionDialog.vue',
  'shared/ui/Button.vue',
]) {
  test('SEC-18 · 生产模板及事件处理器编译 ' + filename, () => {
    compileView(filename)
  })
}
