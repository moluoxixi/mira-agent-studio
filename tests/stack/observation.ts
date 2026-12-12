import { randomBytes } from 'node:crypto'
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3'
import { type Lab, secret, live, until } from './engine.ts'
import { postgres, redis, silo } from './storage.ts'

// Version 3 uses its own clean database and queue. No pre-existing Langfuse
// installation, keys, organization, trace or prompt is read by this fixture.
export async function observability(lab: Lab) {
  const pg = await postgres(lab),
    cache = await redis(lab),
    blobs = await silo(lab)
  const s3 = new S3Client({
    endpoint: blobs.url,
    forcePathStyle: true,
    region: 'us-east-1',
    requestChecksumCalculation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: blobs.access, secretAccessKey: blobs.password },
  })
  try {
    await s3.send(new CreateBucketCommand({ Bucket: 'langfuse' }))
  } finally {
    s3.destroy()
  }
  const password = secret()
  const ch = await lab.service('clickhouse', {
    ports: [8123],
    mem: 1900,
    env: {
      CLICKHOUSE_USER: 'observe',
      CLICKHOUSE_PASSWORD: password,
      CLICKHOUSE_DB: 'default',
    },
  })
  await live(ch.url + '/ping', 60000)
  const pk = 'pk-lf-' + secret(),
    sk = 'sk-lf-' + secret()
  const basic = 'Basic ' + Buffer.from(pk + ':' + sk).toString('base64')
  const config: Record<string, string> = {
    NEXTAUTH_URL: 'http://localhost:3000',
    DATABASE_URL: 'postgresql://mira:' + pg.password + '@postgres:5432/mira',
    TELEMETRY_ENABLED: 'false',
    NEXT_TELEMETRY_DISABLED: '1',
    SALT: secret(),
    ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    CLICKHOUSE_MIGRATION_URL: 'clickhouse://clickhouse:9000',
    CLICKHOUSE_URL: 'http://clickhouse:8123',
    CLICKHOUSE_USER: 'observe',
    CLICKHOUSE_PASSWORD: password,
    CLICKHOUSE_CLUSTER_ENABLED: 'false',
    REDIS_HOST: 'redis',
    REDIS_PORT: '6379',
    REDIS_AUTH: cache.password,
    REDIS_TLS_ENABLED: 'false',
    LANGFUSE_INGESTION_CLICKHOUSE_WRITE_INTERVAL_MS: '1000',
  }
  for (const name of ['EVENT', 'MEDIA']) {
    const prefix = 'LANGFUSE_S3_' + name + '_UPLOAD_'
    for (const [k, v] of Object.entries({
      BUCKET: 'langfuse',
      REGION: 'us-east-1',
      ACCESS_KEY_ID: blobs.access,
      SECRET_ACCESS_KEY: blobs.password,
      ENDPOINT: 'http://minio:9000',
      FORCE_PATH_STYLE: 'true',
      PREFIX: name.toLowerCase() + '/',
    }))
      config[prefix + k] = v
  }
  const web = await lab.service('langfuse', {
    ports: [3000],
    mem: 1700,
    env: {
      ...config,
      NEXTAUTH_SECRET: secret(),
      LANGFUSE_INIT_ORG_ID: 'laborg',
      LANGFUSE_INIT_ORG_NAME: 'Local',
      LANGFUSE_INIT_PROJECT_ID: 'miraqa',
      LANGFUSE_INIT_PROJECT_NAME: 'Mira QA',
      LANGFUSE_INIT_PROJECT_PUBLIC_KEY: pk,
      LANGFUSE_INIT_PROJECT_SECRET_KEY: sk,
      LANGFUSE_INIT_USER_EMAIL: 'admin@example.test',
      LANGFUSE_INIT_USER_NAME: 'QA',
      LANGFUSE_INIT_USER_PASSWORD: secret() + 'Qa9!',
    },
  })
  await live(web.url + '/api/public/health', 150000)
  const worker = await lab.service('langfuse-worker', { mem: 1350, ports: [3030], env: config })
  await live(worker.url + '/api/health', 90000)
  const api = async (path: string) => {
    const r = await fetch(web.url + '/api/public/' + path, {
      headers: { Authorization: basic },
      signal: AbortSignal.timeout(8000),
    })
    if (!r.ok) {
      await r.body?.cancel()
      return
    }
    return r.json()
  }
  await until(
    'Langfuse 验收项目',
    async () => (await api('projects'))?.data?.some((x: any) => x.id === 'miraqa'),
    30000,
  )
  const cfg = lab.file(
    'collector.yaml',
    [
      'receivers:',
      '  otlp:',
      '    protocols:',
      '      http:',
      '        endpoint: 0.0.0.0:4318',
      'exporters:',
      '  otlphttp/langfuse:',
      '    endpoint: http://langfuse:3000/api/public/otel',
      '    headers:',
      '      Authorization: "' + basic + '"',
      'service:',
      '  pipelines:',
      '    traces:',
      '      receivers: [otlp]',
      '      exporters: [otlphttp/langfuse]',
    ].join('\n') + '\n',
    true,
  )
  const collector = await lab.service('otel', {
    ports: [4318],
    mem: 200,
    mounts: [[cfg, '/etc/otelcol-contrib/config.yaml']],
  })
  await live(collector.url + '/v1/traces', 30000, (r) => r.status === 405)
  return {
    web,
    collector,
    pk,
    sk,
    api,
    // Traces and observations are committed independently by the worker.
    // A successful HTTP read of an empty trace does not prove the observations arrived.
    read: (id: string, count: number) =>
      until(
        '已落库的 Langfuse 追踪及 ' + count + ' 条执行记录',
        async () => {
          const view = await api('traces/' + id)
          return view?.observations?.length === count ? view : undefined
        },
        75000,
        1000,
      ),
  }
}
