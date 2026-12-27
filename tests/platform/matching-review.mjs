// Compare only the two independently returned forms. Automatic labels and model
// decisions are deliberately unavailable here. A human adjudicates differences.
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

const fields = ['decision', 'allowedPlans', 'requiredOutputs', 'prohibited', 'question']
const text = (value) => typeof value === 'string' && value.trim().length > 0
const keys = (values) => Array.isArray(values) && values.every(text)
const canonical = (values) => [...new Set(values.map((value) => value.trim()))].sort()

function response(row, id) {
  const { decision, allowedPlans, requiredOutputs, prohibited, question, note } = row
  const complete =
    ['推荐', '追问', '部分覆盖', '无解'].includes(decision) &&
    text(note) &&
    Array.isArray(allowedPlans) &&
    allowedPlans.every((plan) => keys(plan) && plan.length > 0) &&
    (decision !== '推荐' || allowedPlans.length > 0) &&
    keys(requiredOutputs) &&
    keys(prohibited) &&
    (text(question) || (decision !== '追问' && (question === null || question === '')))
  assert.ok(complete, id + ' 答卷未完整填写')
  return {
    decision,
    allowedPlans: canonical(allowedPlans.map((plan) => JSON.stringify(canonical(plan)))),
    requiredOutputs: canonical(requiredOutputs),
    prohibited: canonical(prohibited),
    question: question?.trim() ?? '',
  }
}

export function compareReviews(tasks, first, second) {
  const differences = []
  const table = (answers) => {
    const entries = new Map(answers.map((row) => [row.id, row]))
    assert.ok(entries.size === tasks.length && answers.length === tasks.length, '答卷题号重复或数量不符')
    return entries
  }
  const a = table(first),
    b = table(second)
  for (const { id } of tasks) {
    assert.ok(a.has(id) && b.has(id), id + ' 缺少答卷')
    const left = response(a.get(id), id)
    const right = response(b.get(id), id)
    const changed = fields.filter((key) => !isDeepStrictEqual(left[key], right[key]))
    if (changed.length) differences.push({ id, fields: changed })
  }
  return { questions: tasks.length, differences, adjudications: null, signoff: 'pending' }
}

export function reviewFiles(tasks, first, second) {
  const left = statSync(first),
    right = statSync(second)
  assert.ok(
    left.isFile() && right.isFile() && (left.dev !== right.dev || left.ino !== right.ino),
    '请指定两份独立回收的答卷',
  )
  const read = (file) =>
    readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .map((line, i) => {
        try {
          const row = JSON.parse(line)
          if (row && typeof row.id === 'string') return row
        } catch {
          /* Do not print the reviewer's free text on parse errors. */
        }
        throw Error('答卷第 ' + (i + 1) + ' 条缺少题号或格式不正确')
      })
  return compareReviews(tasks, read(first), read(second))
}
