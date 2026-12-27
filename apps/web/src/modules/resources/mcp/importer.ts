import {
  materialWarning,
  type ImportTools,
  type ToolImport,
  type VerifyTools,
  type OnboardingReceipt,
} from '@mira/contracts/mcp'
import { post } from '../../../utils/request/platform.ts'
import { importPath, serviceOnboarding } from './api.ts'
import { receipt } from './client.ts'

function checked(value: ToolImport, id: string) {
  if (
    value?.requestId !== id ||
    !['imported', 'requirement'].includes(value.state) ||
    !value.serviceId ||
    !value.digest ||
    !Array.isArray(value.items) ||
    !value.items.length ||
    !value.items.every(
      (row) =>
        row.digest &&
        Array.isArray(row.evidence) &&
        row.evidence.length &&
        Array.isArray(row.differences) &&
        row.evidence.every((e) => e.location && e.sourceId && e.digest) &&
        (row.state === 'ready'
          ? row.proposal?.operation === row.operation &&
            row.method === row.proposal?.method &&
            row.path === row.proposal?.path &&
            !!row.routeDigest &&
            !row.differences.length
          : ['requirement', 'blocked'].includes(row.state) && !row.proposal),
    )
  )
    throw Error('导入回执缺少已核来源，请按原操作号重新核对。')
  return value
}
export async function importTools(input: ImportTools) {
  for (const item of input.materials) {
    if (item.kind === 'mcp') continue
    const warning = materialWarning(item.text)
    if (warning) throw Error(warning)
  }
  if (new TextEncoder().encode(JSON.stringify(input)).length > 240000)
    throw Error('材料过大，请按接口拆分为小批次后提交。')
  return checked(await post<ToolImport>(importPath, input), input.requestId)
}
export function verifyImported(batch: ToolImport, selected: string[], id: string): VerifyTools {
  const { connectionId, serviceId, expectedRevision, digest, requestId } = batch
  if (
    !connectionId ||
    batch.state !== 'imported' ||
    selected.length < 1 ||
    selected.length > 8 ||
    new Set(selected).size !== selected.length
  )
    throw Error('请选择 1 至 8 项可核验操作。')
  const tools = selected.map((key) => {
    const row = batch.items.find((op) => op.digest === key)
    if (!row?.proposal || row.state !== 'ready') throw Error('选择中含待核项，请先核对该项或取消勾选。')
    return row.proposal
  })
  return {
    connectionId,
    serviceId,
    expectedRevision,
    requestId: id,
    tools,
    imported: { requestId, digest, selected: [...selected] },
  }
}
export async function batchReceipt(id: string) {
  const result = await post<ToolImport | OnboardingReceipt>(serviceOnboarding.read, { requestId: id })
  if ('items' in result) return checked(result, id)
  return receipt(result, id)
}
