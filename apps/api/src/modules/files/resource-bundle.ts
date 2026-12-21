import type { ResourceFile } from '@mira/contracts/files'
import type { WorkItem } from '@mira/domain/web'
import { check } from '@mira/runner/guards'

export type Row = Record<string, string | number | null>

// A single row owns a single encrypted bundle. Keep the file catalogue, small
// citations, answers and live state in SQL. Never walk arbitrary JSON properties.
type Bundle = { version: 2; text: Record<string, string> }
const threshold = 4096
function visit(item: WorkItem, field: (address: string, value: string, always: boolean) => string) {
  function files(key: string, list?: ResourceFile[], always = false) {
    list?.forEach((file, i) => {
      if (typeof file.text === 'string') file.text = field(key + '/' + i, file.text, always)
    })
  }
  files('attachment', item.files, true)
  files('artifact', item.artifacts, true)
  files('evidence', item.evidence)
  files('collaboration', item.collaborators)
  item.progress?.steps.forEach((step, i) => {
    // The draft text is also present in the tool arguments.
    if (step.kind === 'file' && typeof step.args?.text === 'string')
      step.args.text = field('draft/' + i, step.args.text, true)
    files('result/' + i, step.result, step.kind === 'file')
  })
}

export function split(table: string, record: Row) {
  if (table === 'documents') {
    const data = String(record.body)
    record.body = ''
    return data
  }
  if (table !== 'jobs') return
  const job = JSON.parse(String(record.body)) as WorkItem
  const bundle: Bundle = { version: 2, text: {} }
  visit(job, (address, value, always) => {
    if (!value || (!always && Buffer.byteLength(value) < threshold)) return value
    bundle.text[address] = value
    return ''
  })
  if (!Object.keys(bundle.text).length) return
  record.body = JSON.stringify(job)
  return JSON.stringify(bundle)
}

export function attach(table: string, record: Row, data: string, legacy = false) {
  if (table === 'documents') {
    record.body = data
    return
  }
  check(table === 'jobs', '对象和业务记录不匹配')
  const job = JSON.parse(String(record.body)) as WorkItem
  if (legacy) {
    const previous = JSON.parse(data)
    check(Array.isArray(previous.files))
    job.files = previous.files
    if (previous.answer !== undefined) job.answer = previous.answer
  } else {
    const bundle = JSON.parse(data) as Bundle
    check(bundle.version === 2 && bundle.text)
    visit(job, (address, value) => {
      if (!Object.hasOwn(bundle.text, address)) return value
      const result = bundle.text[address]
      check(value === '' && typeof result === 'string')
      delete bundle.text[address]
      return result
    })
    check(!Object.keys(bundle.text).length, '对象内容缺少对应字段')
  }
  record.body = JSON.stringify(job)
}
