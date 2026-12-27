import { check, AppError } from '@mira/runner/guards'

export async function smallJson(res: Response, limit = 2_000_000) {
  check(res.ok && res.body, '上游连接失败（HTTP ' + res.status + '）', 502)
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = res.body.getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) {
        await reader.cancel()
        throw new AppError('上游应答过长', 502)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new AppError('上游应答格式不正确', 502)
  }
}
