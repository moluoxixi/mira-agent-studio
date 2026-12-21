import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

for (const file of [
  'features/home/pages/Home',
  'features/inbox/components/InboxBadge',
  'features/inbox/components/InboxList',
  'features/inbox/components/InboxHandover',
]) {
  test('首页生产模板及事件编译 · ' + file, () => {
    compileView(file + '.vue')
  })
}
