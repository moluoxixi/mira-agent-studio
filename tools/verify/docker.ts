import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { localDocker } from '@mira/executor/runner/controller'
import { dockerEnv } from '@mira/executor/runner/sandbox'
const file = promisify(execFile)
const { host, config } = localDocker()
const env = dockerEnv(host, config)
export async function docker(...args: string[]) {
  return (
    await file('docker', args, { env, timeout: args[0] === 'pull' ? 2100000 : 60000, maxBuffer: 4194304 })
  ).stdout.trim()
}
