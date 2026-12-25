import type { CaseOutput } from '@mira/domain/staff'
import { tableData } from '@mira/domain/downloads'

type VisibleResult = Pick<CaseOutput, 'status' | 'hidden' | 'agent' | 'v' | 'answer' | 'continued'>

function rows(text: string) {
  if (!/^\s*\|?\s*:?-{2,}:?\s*\|\s*:?-{2,}/m.test(text)) return 0
  return Math.max(0, tableData(text).length - 1)
}

// Only count rows in two results the caller can still see. Do not infer the
// content of sealed results, or assume a deliberate removal was a model error.
export function continuationNotice(previous: VisibleResult | undefined, current: VisibleResult) {
  if (
    !current.continued ||
    !previous ||
    previous.hidden ||
    current.hidden ||
    previous.agent !== current.agent ||
    previous.v !== current.v ||
    previous.status !== 'done' ||
    current.status !== 'done' ||
    !previous.answer ||
    !current.answer
  )
    return ''
  if (previous.answer.length > 1500) return '本轮仅参考上轮结果的前 1500 字，请核对未带入的内容。'
  const before = rows(previous.answer)
  const after = rows(current.answer)
  return before && after && after < before
    ? '首张表格从 ' + before + ' 行减至 ' + after + ' 行，请在结案前核对是否有遗漏。'
    : ''
}
