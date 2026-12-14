import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileScript, parse } from 'vue/compiler-sfc'

// Compile the actual production templates. Type checking alone can accept
// multi-statement event expressions that fail when the template is inlined.
for (const file of [
  'pages/Employees',
  'components/EmployeeAssignment',
  'components/EmployeeButton',
  'components/EmployeeHandover',
  'components/EmployeePerformance',
  'components/EmployeeRecipients',
  'components/EmployeeReview',
]) {
  test('员工页面生产模板编译 · ' + file, () => {
    const filename = 'src/' + file + '.vue'
    const source = readFileSync(new URL('../' + filename, import.meta.url), 'utf8')
    const { descriptor, errors } = parse(source, { filename })
    assert.deepEqual(errors, [])
    assert.ok(descriptor.template && descriptor.scriptSetup)
    compileScript(descriptor, { id: file.split('/')[1], isProd: true, inlineTemplate: true })
  })
}
