/** Local protocol double. Its environment and stdin contain no control, storage or model credentials. */
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { validateCommand, type Command } from './runtime-protocol.ts'
import { acquireInstance } from './instance.ts'

const stdin = createInterface({ input: process.stdin, crlfDelay: Infinity })[Symbol.asyncIterator]()
const write = (data: object) => process.stdout.write(JSON.stringify(data) + '\n')
async function read() {
  const next = await stdin.next()
  if (next.done || next.value.length > 1048576) throw Error()
  return JSON.parse(next.value)
}
async function take(seq: number) {
  const data: unknown = await read()
  validateCommand(data, seq, 1)
  return data as Command
}
async function run() {
  delete process.env.__CF_USER_TEXT_ENCODING
  const home = process.env.HOME!
  if (!home || readdirSync(home).length || Object.keys(process.env).some((name) => name !== 'HOME'))
    throw Error()
  const { engine, previous } = await read()
  if (engine !== 'codex' && engine !== 'dsh') throw Error()
  const files = readdirSync('../harness')
  const name = engine === 'codex' ? 'codex-session.json' : 'dsh-session.json'
  const origin = join('../harness', name)
  if (files.length !== (previous ? 1 : 0) || (previous && files[0] !== name)) throw Error()
  const expected = previous ?? { engine, threadId: randomUUID(), offset: 0, format: 'mira-rehearsal-v1' }
  if (previous && JSON.stringify(previous) !== readFileSync(origin, 'utf8')) throw Error()
  if (expected.engine !== engine || expected.format !== 'mira-rehearsal-v1') throw Error()
  const owned = join(home, name)
  writeFileSync(owned, JSON.stringify(expected), { flag: 'wx', mode: 0o600 })
  write({ type: 'ready', position: expected })
  const input = await take(1)
  if (input.type !== 'turn') throw Error()
  const digest = createHash('sha256').update(input.payload).digest('hex')
  write({ type: 'generate', digest })
  const result = await take(2)
  if (result.type !== 'result') throw Error()
  const next = { ...expected, offset: expected.offset + 1 }
  if (existsSync(origin + '.next')) throw Error()
  writeFileSync(origin + '.next', JSON.stringify(next), { mode: 0o600, flag: 'wx', flush: true })
  renameSync(origin + '.next', origin)
  if (readFileSync(origin, 'utf8') !== JSON.stringify(next)) throw Error()
  write({ type: 'done', n: 1, text: result.text, position: next })
}
try {
  const lease = acquireInstance(join(process.env.HOME!, '..', '..'))
  try {
    await run()
  } finally {
    lease.close()
  }
} catch {
  process.exitCode = 1
} finally {
  await stdin.return?.()
  process.stdin.destroy()
}
