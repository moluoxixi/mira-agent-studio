import { Readable } from 'node:stream'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import {
  S3Client,
  PutObjectCommand,
  HeadBucketCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3'
import { check } from '@mira/runner/guards'
import { safeUrl } from '../../modules/connections/public.ts'

export const maxFileBytes = 10 * 1024 * 1024
const overhead = 28
export const fileHash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export class Envelope {
  private macKey: Buffer
  private aesKey: Buffer
  constructor(master: Buffer, namespace: string) {
    check(master.length === 32, '集群数据主密钥应为 32 字节')
    this.macKey = createHmac('sha256', master)
      .update('mira/id/v1/' + namespace)
      .digest()
    this.aesKey = createHmac('sha256', master)
      .update('mira/data/v1/' + namespace)
      .digest()
  }
  fingerprint(value: string) {
    return createHmac('sha256', this.macKey).update(value).digest('hex')
  }
  seal(key: string, plain: string) {
    const iv = randomBytes(12)
    const enc = createCipheriv('aes-256-gcm', this.aesKey, iv)
    enc.setAAD(Buffer.from(key))
    const bytes = Buffer.concat([enc.update(plain, 'utf8'), enc.final()])
    return Buffer.concat([iv, enc.getAuthTag(), bytes])
  }
  // Streaming files use IV || ciphertext || tag. Keep the original text
  // envelope (IV || tag || ciphertext) unchanged for existing installations.
  async *encryptFile(
    ref: string,
    source: AsyncIterable<Uint8Array>,
    size: number,
    done: (hash: string) => void,
  ) {
    const iv = randomBytes(12),
      hash = createHash('sha256')
    const enc = createCipheriv('aes-256-gcm', this.aesKey, iv)
    enc.setAAD(Buffer.from('file/' + ref))
    let seen = 0
    yield iv
    for await (const chunk of source) {
      seen += chunk.byteLength
      check(seen <= size && seen <= maxFileBytes, '原件超过声明大小', 413)
      hash.update(chunk)
      yield enc.update(chunk)
    }
    check(seen === size, '原件接收不完整')
    const end = enc.final()
    done(hash.digest('hex'))
    yield Buffer.concat([end, enc.getAuthTag()])
  }
  decryptFile(ref: string, bytes: Buffer) {
    const dec = createDecipheriv('aes-256-gcm', this.aesKey, bytes.subarray(0, 12))
    dec.setAAD(Buffer.from('file/' + ref))
    dec.setAuthTag(bytes.subarray(-16))
    return Buffer.concat([dec.update(bytes.subarray(12, -16)), dec.final()])
  }
  open(key: string, bytes: Buffer) {
    const dec = createDecipheriv('aes-256-gcm', this.aesKey, bytes.subarray(0, 12))
    dec.setAAD(Buffer.from(key))
    dec.setAuthTag(bytes.subarray(12, 28))
    return Buffer.concat([dec.update(bytes.subarray(28)), dec.final()]).toString('utf8')
  }
}
export function objectClient() {
  const endpoint = process.env.MIRA_S3_URL,
    accessKeyId = process.env.MIRA_S3_ACCESS,
    secretAccessKey = process.env.MIRA_S3_SECRET
  check(endpoint && accessKeyId && secretAccessKey, '请配置对象存储地址和访问凭据')
  const url = new URL(safeUrl(endpoint))
  check(url.pathname === '/', '对象存储需要完整源地址')
  return new S3Client({
    endpoint: url.origin,
    forcePathStyle: true,
    region: process.env.MIRA_S3_REGION || 'us-east-1',
    credentials: { accessKeyId, secretAccessKey },
    maxAttempts: 2,
    requestChecksumCalculation: 'WHEN_REQUIRED',
  })
}
// Objects never use member names, file paths or business titles. The location is bound
// to installation, team, record and content, so a swapped object fails authentication.
export class Objects {
  private client = objectClient()
  private key: Envelope
  private bucket: string
  private prefix: string
  constructor(namespace: string, key: Envelope) {
    const bucket = process.env.MIRA_S3_BUCKET
    check(bucket && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket), '请填写 S3 存储桶名称')
    this.bucket = bucket
    this.prefix = 'mira/v1/' + namespace + '/'
    this.key = key
  }
  async check() {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }), {
      abortSignal: AbortSignal.timeout(10000),
    })
  }
  reference(team: string, address: string, data: string) {
    return (
      this.prefix +
      this.key.fingerprint(team).slice(0, 24) +
      '/' +
      this.key.fingerprint(address + '\n' + data) +
      '.bin'
    )
  }
  private at(ref: string) {
    check(
      ref.startsWith(this.prefix) && /^[0-9a-f]{24}\/[0-9a-f]{64}\.bin$/.test(ref.slice(this.prefix.length)),
      '无效对象路径',
    )
    return { Bucket: this.bucket, Key: ref }
  }
  fileReference(team: string, id: string) {
    check(/^[\w-]{16}$/.test(id))
    return this.reference(team, 'file/v1/' + id, '')
  }
  async upload(ref: string, source: AsyncIterable<Uint8Array>, size: number, signal: AbortSignal) {
    check(Number.isSafeInteger(size) && size > 0 && size <= maxFileBytes, '单份文件限 10 MiB', 413)
    let hash = ''
    const abortSignal = AbortSignal.any([signal, AbortSignal.timeout(90000)])
    const body = Readable.from(
      this.key.encryptFile(ref, source, size, (value) => {
        hash = value
      }),
      { objectMode: false, signal: abortSignal },
    )
    try {
      await this.client.send(
        new PutObjectCommand({
          ...this.at(ref),
          Body: body,
          ContentLength: size + overhead,
          ContentType: 'application/octet-stream',
        }),
        { abortSignal },
      )
      check(hash, '原件接收不完整')
      return hash
    } finally {
      body.destroy()
    }
  }
  async download(ref: string, size: number, hash: string, signal?: AbortSignal) {
    check(size > 0 && size <= maxFileBytes)
    const timeout = AbortSignal.timeout(30000)
    const obj = await this.client.send(new GetObjectCommand(this.at(ref)), {
      abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!obj.Body || obj.ContentLength !== size + overhead) {
      if (obj.Body instanceof Readable) obj.Body.destroy()
      check(false, '对象大小与记录不匹配')
    }
    const bytes = this.key.decryptFile(ref, Buffer.from(await obj.Body.transformToByteArray()))
    check(bytes.length === size && fileHash(bytes) === hash, '对象校验失败')
    return bytes
  }
  async save(ref: string, data: string) {
    check(Buffer.byteLength(data) + overhead <= 8388608, '对象大小超出范围')
    const body = this.key.seal(ref, data)
    await this.client.send(
      new PutObjectCommand({ ...this.at(ref), Body: body, ContentType: 'application/octet-stream' }),
      { abortSignal: AbortSignal.timeout(20000) },
    )
  }
  async read(ref: string) {
    const obj = await this.client.send(new GetObjectCommand(this.at(ref)), {
      abortSignal: AbortSignal.timeout(20000),
    })
    check(obj.Body && obj.ContentLength && obj.ContentLength <= 8388608, '远程对象大小超出范围')
    return this.key.open(ref, Buffer.from(await obj.Body.transformToByteArray()))
  }
  async delete(ref: string) {
    await this.client.send(new DeleteObjectCommand(this.at(ref)), { abortSignal: AbortSignal.timeout(12000) })
  }
  close() {
    this.client.destroy()
  }
}
