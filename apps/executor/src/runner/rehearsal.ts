import { spawn } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import type { NativePosition } from './checkpoint.ts'
import { check } from '@mira/server/guards'
import { incompatible, maxFrame, validateCommand, type Command, type Frame } from './runtime-protocol.ts'

export async function rehearsal(
  root: string,
  engine: NativePosition['engine'],
  previous: NativePosition | undefined,
  exchange: (step: (command: Command) => Promise<Frame>) => Promise<void>,
  timeout: number,
) {
  const home = join(root, 'data', 'mira', engine)
  mkdirSync(home, { recursive: true, mode: 0o700 })
  const source = import.meta.url.endsWith('.ts')
  const entry = fileURLToPath(
    new URL(source ? './rehearsal-child.ts' : './rehearsal-child.js', import.meta.url),
  )
  // A built guest must resolve its domain dependencies from the same build without inheriting host flags.
  const child = spawn(process.execPath, source ? [entry] : ['--conditions=mira-built', entry], {
    env: { HOME: home },
    cwd: join(root, 'mnt', 'mira', 'workspace'),
    stdio: 'pipe',
    timeout,
  })
  const closed = new Promise<boolean>((resolve) => {
    child.once('error', () => resolve(false))
    child.once('close', (code) => resolve(code === 0))
  })
  child.stdin.on('error', () => child.kill())
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]()
  const send = (data: object) => child.stdin.write(JSON.stringify(data) + '\n')
  async function read(type: string): Promise<Frame> {
    const item = await lines.next()
    check(!item.done && item.value.length <= maxFrame, incompatible)
    const frame = JSON.parse(item.value)
    check(frame?.type === type, incompatible)
    return frame
  }
  try {
    send({ engine, previous })
    const start = (await read('ready')).position as NativePosition
    check(
      start?.engine === engine &&
        start.format === 'mira-rehearsal-v1' &&
        (previous
          ? previous.threadId === start.threadId && previous.offset === start.offset
          : start.offset === 0),
      incompatible,
    )
    let seq = 0,
      position: NativePosition | undefined
    await exchange(async (command) => {
      validateCommand(command, ++seq, 1)
      send(command)
      const response = await read(seq === 1 ? 'generate' : 'done')
      if (seq === 2) position = response.position as NativePosition
      return response
    })
    child.stdin.end()
    check(
      seq === 2 &&
        position?.engine === engine &&
        position.threadId === start.threadId &&
        position.offset === start.offset + 1 &&
        position.format === start.format &&
        (await closed),
      incompatible,
    )
    return position
  } finally {
    if (child.exitCode === null) child.kill()
    await closed
  }
}
