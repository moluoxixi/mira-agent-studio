import type { Access } from '../access/public.ts'
import { plain } from '../content/public.ts'
import type { Views } from '../core/public.ts'
import {
  Database,
  Failure,
  changed,
  found,
  list,
  only,
  sha256,
  string,
  text,
  type Actor,
  type Json,
} from '../core/public.ts'
import { JobsStore } from './store.generated.ts'

const contextLimit = 120000
const limit = 10 * 1024 * 1024,
  block = 384 * 1024
const readable = new Set(['txt', 'md', 'csv', 'tsv', 'json', 'log'])

function decode(raw: unknown) {
  if (typeof raw !== 'string') throw Failure.invalid()
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.toString('base64') !== raw) throw Failure.invalid()
  return bytes
}
function chunks(input: Json) {
  let size = 0
  return Buffer.concat(
    list(input, 'chunks', 32).map((raw) => {
      const bytes = decode(raw)
      size += bytes.length
      if (!bytes.length || bytes.length > block || size > limit) throw new Failure(413, 'FILE_SIZE')
      return bytes
    }),
  )
}

export class JobFiles {
  readonly #jobsStore: JobsStore

  private readonly access: Access
  constructor(db: Database, access: Access) {
    this.#jobsStore = new JobsStore(db)

    this.access = access
  }
  private epoch(a: Actor) {
    return a.space == null ? a.identityEpoch : this.access.member(a, a.space)
  }

  upload(a: Actor, input: Json) {
    only(input, 'requestId', 'name', 'mediaType', 'data', 'chunks', 'extracted')
    if ('chunks' in input === 'data' in input) throw Failure.invalid()
    const bytes = 'chunks' in input ? chunks(input) : decode(string(input, 'data'))
    return this.save(
      a,
      string(input, 'name'),
      string(input, 'mediaType'),
      bytes,
      'extracted' in input ? text(input, 'extracted', 100000) : null,
    )
  }

  save(a: Actor, name: string, mediaType: string, bytes: Buffer, extracted: string | null = null) {
    this.access.require(a, 'jobs.upload')
    if (!bytes.length || bytes.length > limit) throw new Failure(413, 'FILE_SIZE')
    if (
      !/^[^/\\:\x00-\x1f\x7f]{1,200}$/u.test(name) ||
      name.startsWith('.') ||
      name !== name.trim() ||
      !/^[a-zA-Z0-9+.-]+\/[a-zA-Z0-9+.-]{1,128}$/.test(mediaType)
    )
      throw Failure.invalid()
    const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase()
    if (!readable.has(ext) && !['pdf', 'xlsx', 'docx'].includes(ext)) throw Failure.invalid()
    const meta = { fileId: Database.id(), name, mediaType, digest: sha256(bytes), size: bytes.length }
    const encoded: string[] = [],
      data: Json = { ...meta, chunks: encoded }
    for (let i = 0; i < bytes.length; i += block)
      encoded.push(bytes.subarray(i, i + block).toString('base64'))
    if (readable.has(ext)) {
      const value = bytes.toString('utf8')
      if (
        !bytes.equals(Buffer.from(value)) ||
        value.includes('\0') ||
        (extracted != null && value !== extracted)
      )
        throw Failure.invalid()
      if (value.trim() && value.length <= 100000) data.text = value
    } else if (extracted != null) {
      if (
        ext === 'pdf'
          ? !bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))
          : bytes.length < 4 || bytes[0] !== 80 || bytes[1] !== 75
      )
        throw Failure.invalid()
      data.text = extracted
    }
    changed(
      this.#jobsStore.jobUpload({
        tenantId: a.tenant,
        fileId: meta.fileId,
        actor: a.actor,
        spaceId: a.space,
        membershipEpoch: this.epoch(a),
        mediaType,
        sizeBytes: bytes.length,
        digest: meta.digest,
        contentId: this.access.putContent(a, 'file', data),
        createdMs: Date.now(),
      }),
    )
    return meta
  }
  private permitted(a: Actor, id: string) {
    const row = found(this.#jobsStore.jobFile({ tenantId: a.tenant, fileId: id }))
    if (a.actor !== row.actor || a.space !== row.space_id || this.epoch(a) !== row.membership_epoch)
      throw Failure.invisible()
    return row
  }
  file(a: Actor, id: string, kind: 'info' | 'download' | 'material') {
    this.access.require(a, kind === 'info' ? 'jobs.upload' : 'jobs.download')
    const row = this.permitted(a, id)
    const data = this.access.content(a, 'file', row.content_id)
    if (row.digest !== sha256(chunks(data))) throw Failure.unavailable()
    if (kind !== 'material') delete data.text
    if (kind !== 'download') delete data.chunks
    return data
  }
  attach(a: Actor, job: string, id: string, ordinal: number) {
    this.access.require(a, 'jobs.upload')
    const row = this.permitted(a, id)
    changed(
      this.#jobsStore.jobAttach({ tenantId: a.tenant, jobId: job, fileId: id, ordinal, digest: row.digest }),
    )
  }
  context(a: Actor, job: string) {
    return this.format(a, this.#jobsStore.jobFiles({ tenantId: a.tenant, jobId: job }))
  }
  remaining(a: Actor, lines: Views['IntakeLinesView'][], slots: number, inputBytes: number) {
    const text = this.format(a, lines)
    const contextRemaining = contextLimit - text.length
    const modelRemainingBytes = inputBytes - Buffer.byteLength(text)
    // A minimal workbench document has a name (a.md), three separators and one text character.
    if (Math.min(contextRemaining, modelRemainingBytes) < (slots - lines.length) * 8)
      throw new Failure(422, 'CONTEXT_LIMIT')
    return { contextRemaining, modelRemainingBytes }
  }
  source(a: Actor, file: Views['JobFilesView'] | Views['IntakeLinesView']) {
    this.access.require(a, 'jobs.upload')
    const row = this.permitted(a, file.file_id)
    if (file.digest !== row.digest) throw Failure.forbidden()
    const data = this.access.content(a, 'file', row.content_id)
    if (data.fileId !== file.file_id || data.digest !== row.digest || data.size !== row.size_bytes)
      throw Failure.unavailable()
    if (data.text == null) throw new Failure(422, 'TEXT_REQUIRED')
    return { name: plain(data.name, 200), text: plain(data.text, 100000) }
  }
  private format(a: Actor, files: (Views['JobFilesView'] | Views['IntakeLinesView'])[]) {
    let input = ''
    for (const file of files) {
      const { name, text } = this.source(a, file)
      input += '\n\n' + name + '\n' + text
      if (input.length > contextLimit) throw new Failure(422, 'CONTEXT_LIMIT')
    }
    return input
  }
}
