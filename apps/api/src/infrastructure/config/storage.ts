import { check } from '@mira/runner/guards'

export function storageId() {
  const id = process.env.MIRA_STORAGE_ID
  check(id && /^[a-z][a-z0-9-]{1,46}$/.test(id), '请指定独立的 MIRA_STORAGE_ID，使用小写字母、数字和短横线')
  return id
}
