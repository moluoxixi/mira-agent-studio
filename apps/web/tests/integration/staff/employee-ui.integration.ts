import test from 'node:test'
import { compileView } from '../../helpers/vue.ts'

for (const file of [
  'features/staff/pages/Employees',
  'features/staff/components/MemoryList',
  'features/staff/components/PlanList',
  'features/staff/components/ProfileDetails',
  'features/staff/components/TrialSteps',
  'features/staff/components/CaseList',
  'features/staff/components/EmployeeAssignment',
  'features/staff/components/ContinueCase',
  'features/staff/components/AssignmentOptions',
  'shared/ui/Button',
  'features/staff/components/EmployeeHandover',
  'features/staff/components/EmployeePerformance',
  'features/staff/components/EmployeeRecipients',
  'features/staff/components/EmployeeReview',
]) {
  test('员工页面生产模板编译 · ' + file, () => {
    compileView(file + '.vue')
  })
}
