import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

for (const file of [
  'modules/workbench/home/index',
  'modules/workbench/inbox/components/InboxBadge/index',
  'modules/workbench/inbox/components/InboxList/index',
  'modules/workbench/inbox/components/InboxHandover/index',
]) {
  test('首页生产模板及事件编译 · ' + file, () => {
    compileView(file + '.vue')
  })
}
