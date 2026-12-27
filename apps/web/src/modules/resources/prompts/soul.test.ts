import test from 'node:test'
import assert from 'node:assert/strict'
import { loadSoul, soulFile } from './soul.ts'

test('T06 | SOUL.md 保留换行、结尾空白和 BOM。非 UTF-8、超长文件不进入编辑器', async () => {
  const body = '\uFEFF# 角色\r\n 复核员 \t\r\n'
  const content = await loadSoul(new File([body], 'SOUL.md'))
  assert.equal(content, body)
  assert.deepEqual(await soulFile(content).arrayBuffer(), new TextEncoder().encode(body).buffer)
  await assert.rejects(loadSoul(new File([new Uint8Array([0xff])], 'SOUL.md')))
  await assert.rejects(loadSoul(new File(['词'.repeat(6001)], 'SOUL.md')))
})
