import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

for (const file of [
  'modules/workbench/staff/index',
  'modules/workbench/staff/components/MemoryList/index',
  'modules/workbench/staff/components/PlanList/index',
  'modules/workbench/staff/components/ProfileDetails/index',
  'modules/workbench/staff/components/TrialSteps/index',
  'modules/workbench/staff/components/CaseList/index',
  'modules/workbench/staff/components/EmployeeAssignment/index',
  'modules/workbench/staff/components/ContinueCase/index',
  'modules/workbench/staff/components/AssignmentOptions/index',
  'components/BaseButton/index',
  'modules/workbench/staff/components/EmployeeHandover/index',
  'modules/workbench/staff/components/EmployeePerformance/index',
  'modules/workbench/staff/components/EmployeeRecipients/index',
  'modules/workbench/staff/components/EmployeeReview/index',
]) {
  test('员工页面生产模板编译 · ' + file, () => {
    compileView(file + '.vue')
  })
}
