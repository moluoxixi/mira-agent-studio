import { type Lab, secret, docker, live, until } from './engine.ts'
export async function silo(lab: Lab) {
  const access = 'qa' + secret().slice(0, 12),
    password = secret()
  const instance = await lab.service('minio', {
    ports: [9000],
    mem: 384,
    env: {
      MINIO_ROOT_USER: access,
      MINIO_ROOT_PASSWORD: password,
      MINIO_BROWSER: 'off',
    },
    cmd: ['server', '/data'],
  })
  await live(instance.url + '/minio/health/live', 45000)
  return { ...instance, password, access }
}
export async function postgres(lab: Lab) {
  const password = secret()
  const db = await lab.service('postgres', {
    ports: [5432],
    mem: 360,
    env: {
      POSTGRES_USER: 'mira',
      POSTGRES_PASSWORD: password,
      POSTGRES_DB: 'mira',
    },
  })
  await until(
    'PostgreSQL',
    () =>
      docker('exec', db.id, 'pg_isready', '-h', '127.0.0.1', '-U', 'mira').then(
        () => true,
        () => false,
      ),
    60000,
  )
  return { ...db, password }
}
export async function redis(lab: Lab) {
  const password = secret()
  const cfg = lab.file(
    'redis.conf',
    'requirepass ' + password + '\nappendonly yes\nmaxmemory-policy noeviction\n',
    true,
  )
  const db = await lab.service('redis', {
    ports: [6379],
    mem: 192,
    mounts: [[cfg, '/etc/redis/qa.conf']],
    cmd: ['redis-server', '/etc/redis/qa.conf'],
  })
  await until(
    'Redis',
    () =>
      docker('exec', db.id, 'redis-cli', 'ping').then(
        (s) => s.includes('NOAUTH'),
        () => false,
      ),
    30000,
  )
  return { ...db, password }
}

export async function central(lab: Lab) {
  const pg = await postgres(lab)
  const cache = await redis(lab)
  const blobs = await silo(lab)
  const { randomBytes } = await import('node:crypto')
  const master = randomBytes(32).toString('base64'),
    bucket = 'mira-' + secret().slice(0, 10)
  const env = {
    MIRA_MASTER_KEY: master,
    MIRA_STORAGE_ID: lab.label,
    MIRA_PG_HOST: '127.0.0.1',
    MIRA_PG_PORT: String(pg.port(5432)),
    MIRA_PG_PASSWORD: pg.password,
    MIRA_PG_USER: 'mira',
    MIRA_PG_DATABASE: 'mira',
    MIRA_REDIS_HOST: '127.0.0.1',
    MIRA_REDIS_PORT: String(cache.port(6379)),
    MIRA_REDIS_PASSWORD: cache.password,
    MIRA_S3_URL: blobs.url,
    MIRA_S3_ACCESS: blobs.access,
    MIRA_S3_SECRET: blobs.password,
    MIRA_S3_BUCKET: bucket,
  }
  Object.assign(process.env, env)
  lab.after(() => {
    for (const k of Object.keys(env)) delete process.env[k]
  })
  const { objectClient } = await import('../../apps/api/src/infrastructure/objects/objects.ts')
  const { CreateBucketCommand } = await import('@aws-sdk/client-s3')
  const client = objectClient()
  lab.after(() => client.destroy())
  await client.send(new CreateBucketCommand({ Bucket: bucket }))
  return { pg, cache, blobs, bucket, client, env }
}
