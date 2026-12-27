import { mkdtempSync, writeFileSync, readFileSync, rmdirSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { startSandboxMock } from './mock.mjs'

// A fresh synthetic key per process. Do not inspect the operator's E2B_* variables.
process.umask(0o077)
const server = await startSandboxMock({ port: Number(process.argv[2] ?? 0) })
try {
  const dir = mkdtempSync(join(resolve(process.argv[3] ?? tmpdir()), 'mira-aliyun-mock-'))
  const file = join(dir, 'client.json')
  const body =
    JSON.stringify(
      {
        apiKey: server.keys[0],
        apiUrl: server.apiUrl,
        sandboxUrl: server.apiUrl,
        domain: 'sandbox.invalid',
        debug: false,
      },
      null,
      2,
    ) + '\n'
  writeFileSync(file, body, { mode: 0o600, flag: 'wx' })
  let stopping = false
  const stop = async () => {
    if (stopping) return
    stopping = true
    await server.close()
    try {
      if (readFileSync(file, 'utf8') === body) unlinkSync(file)
      rmdirSync(dir)
    } catch {
      console.error('模拟配置已变动，请核对目录 ' + dir)
    }
  }
  // npm can forward the terminal's signal again while the HTTP server is draining.
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  console.log('本地阿里云沙箱接口模拟，未连接云端，不执行命令。')
  console.log(server.apiUrl)
  console.log(file)
} catch (e) {
  await server.close()
  throw e
}
