import type { ResourceCommand } from '@mira/contracts/operations'
import { PlatformError, post } from '../../../utils/request/platform'
import type { Asset } from '../catalog/public'
import { soulApi } from './api'

export async function openSoul(row: Asset, exporting = false) {
  const draft = row.state === 'draft'
  if (draft && exporting) throw Error('请选择已发布版本后导出')
  const response = await post(
    draft ? soulApi.draft : exporting ? soulApi.export : soulApi.read,
    draft ? { id: row.id } : { id: row.id, version: row.revision },
  )
  if (
    typeof response.body !== 'string' ||
    response.revision !== row.revision ||
    response.state !== row.state ||
    response.title !== row.title
  )
    throw Error('角色版本已变化，请刷新后重新打开')
  return response.body
}
export async function saveSoul(
  command: ResourceCommand,
  id: string,
  title: string,
  body: string,
  expectedRevision: number,
  importing: boolean,
) {
  const input = { ...command, id, title, body, expectedRevision }
  const response = importing
    ? await post(soulApi.import, { ...input, overwrite: expectedRevision > 0 })
    : await post(soulApi.save, input)
  if (
    response.id !== id ||
    response.revision !== expectedRevision + 1 ||
    typeof response.digest !== 'string' ||
    !response.digest
  )
    throw new PlatformError(502, 'BAD_RESPONSE')
}
