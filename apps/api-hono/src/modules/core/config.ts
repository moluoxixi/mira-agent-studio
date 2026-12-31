import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import {
  Failure,
  asObject,
  bool,
  envName,
  hash,
  id,
  list,
  only,
  parseObject,
  sha256,
  type Env,
  type Json,
} from './input.ts'

export class Secrets {
  readonly #key: Buffer
  constructor(key: string) {
    if (!/^[0-9a-f]{64}$/.test(key)) throw Failure.invalid()
    this.#key = Buffer.from(key, 'hex')
  }
  seal(aad: string, bytes: Uint8Array) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.#key, iv)
    cipher.setAAD(Buffer.from(aad))
    return Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()])
  }
  open(aad: string, input: Uint8Array, expected: string) {
    try {
      if (input.length <= 28) throw Failure.unavailable()
      const decipher = createDecipheriv('aes-256-gcm', this.#key, input.subarray(0, 12))
      decipher.setAAD(Buffer.from(aad))
      decipher.setAuthTag(input.subarray(-16))
      const bytes = Buffer.concat([decipher.update(input.subarray(12, -16)), decipher.final()])
      if (sha256(bytes) !== expected) throw Failure.unavailable()
      return parseObject(bytes)
    } catch {
      throw Failure.unavailable()
    }
  }
}

export type ControlConfig = {
  installationId: string
  capabilities: ReadonlySet<string>
  rehearsal: boolean
  tenants: Json[]
  environment: Env
  secrets: Secrets
  verifier: string
}
export function absolute(value: string | undefined) {
  if (!value || !isAbsolute(value)) throw Failure.invalid()
  return value
}
export function configure(env: Env): ControlConfig {
  const input = parseObject(readFileSync(absolute(env.MIRA_PLATFORM_CONFIG)))
  only(input, 'schemaVersion', 'dialect', 'installationId', 'keyEnv', 'capabilities', 'tenants', 'rehearsal')
  if (input.schemaVersion !== 'DB03' || input.dialect !== 'sqlite') throw Failure.invalid()
  const installationId = id(input, 'installationId')
  const key = env[envName(input, 'keyEnv')] ?? ''
  const secrets = new Secrets(key)
  const rehearsal = Object.hasOwn(input, 'rehearsal') && bool(input, 'rehearsal')
  const capabilities = new Set(['core'])
  for (const domain of list(input, 'capabilities', 1024)) {
    if (typeof domain !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(domain) || capabilities.has(domain))
      throw Failure.invalid()
    capabilities.add(domain)
  }
  const tenants = list(input, 'tenants', 100000).map(asObject)
  if (new Set(tenants.map((item) => id(item, 'tenant'))).size !== tenants.length) throw Failure.invalid()
  let verifier = hash('DB03', 'hono', 'sqlite', installationId, String(rehearsal), key)
  const journal = env.MIRA_DB03_JOURNAL_KEY
  if (journal !== undefined) {
    if (!/^[0-9a-f]{64}$/.test(journal) || journal === key) throw Failure.invalid()
    verifier = hash(verifier, 'journal', hash(journal))
  }
  return { installationId, capabilities, rehearsal, tenants, environment: env, secrets, verifier }
}
