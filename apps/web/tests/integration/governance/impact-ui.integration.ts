import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'
for (const component of ['ImpactDialog', 'ImpactPanel', 'ImpactDetails', 'ImpactNotices']) {
  test('生产模板与渲染函数 · ' + component, () => {
    compileView('modules/management/governance/components/' + component + '/index.vue')
  })
}
