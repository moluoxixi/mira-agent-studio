import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import {
  S3Client,
  PutObjectCommand,
  HeadBucketCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from '@aws-sdk/client-s3'
import { check } from './core.ts'
import { safeUrl } from './registry.ts'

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
  async save(ref: string, data: string) {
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
