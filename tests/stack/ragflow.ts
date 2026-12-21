import { type Lab, docker, secret, live, until, nonce } from './engine.ts'
import { silo } from './storage.ts'
import { embeddings } from './embedding.ts'
import assert from 'node:assert/strict'

// Throw-away RAGFlow installation. Only the API and the dependency readiness
// checks are forwarded to loopback. No operating account or remote model is used.
export async function knowledge(lab: Lab) {
  const esPwd = secret(),
    sqlPwd = secret(),
    kvPwd = secret()
  const es = await lab.service('elasticsearch', {
    alias: 'es01',
    ports: [9200],
    mem: 1580,
    flags: ['--tmpfs', '/tmp:mode=1777,size=256m'],
    env: {
      'node.name': 'es01',
      'discovery.type': 'single-node',
      'xpack.ml.enabled': 'false',
      'xpack.security.enabled': 'true',
      'xpack.security.http.ssl.enabled': 'false',
      'xpack.security.transport.ssl.enabled': 'false',
      'ingest.geoip.downloader.enabled': 'false',
      'xpack.profiling.enabled': 'false',
      ELASTIC_PASSWORD: esPwd,
      ES_JAVA_OPTS: '-Xms512m -Xmx512m -XX:ActiveProcessorCount=2',
    },
  })
  const db = await lab.service('mysql', {
    mem: 640,
    env: { MYSQL_ROOT_PASSWORD: sqlPwd, MYSQL_DATABASE: 'rag_flow', MYSQL_ROOT_HOST: '%' },
    cmd: [
      '--performance-schema=OFF',
      '--default-authentication-plugin=mysql_native_password',
      '--max_connections=180',
      '--innodb-buffer-pool-size=100M',
      '--character-set-server=utf8mb4',
      '--collation-server=utf8mb4_unicode_ci',
    ],
  })
  const kvConfig = lab.file(
    'kvrocks.conf',
    'bind 0.0.0.0\nport 6379\ndir /tmp\nrequirepass ' + kvPwd + '\n',
    true,
  )
  // The image probes 6666 by default. This instance uses RAGFlow's 6379 and requires auth.
  const kv = await lab.service('kvrocks', {
    mem: 378,
    mounts: [[kvConfig, '/etc/mira.conf']],
    env: { REDISCLI_AUTH: kvPwd },
    flags: [
      '--entrypoint',
      'kvrocks',
      '--health-cmd',
      'redis-cli -p 6379 PING | grep -qx PONG',
      '--health-interval',
      '5s',
      '--health-timeout',
      '5s',
      '--health-start-period',
      '10s',
    ],
    cmd: ['-c', '/etc/mira.conf', '--dir', '/tmp'],
  })
  await lab.service('nats', { mem: 170, cmd: ['-js', '-sd', '/data'] })
  const s3 = await silo(lab)
  const embedding = await embeddings(lab)
  await live(es.url, 135000, (r) => r.status === 401)
  await until(
    'KVrocks 已通过带身份的连接检查',
    async () => (await docker('inspect', '--format', '{{.State.Health.Status}}', kv.id)) === 'healthy',
    60000,
    1500,
  )
  await until(
    'MySQL',
    () =>
      docker('exec', db.id, 'mysqladmin', 'ping', '-h', '127.0.0.1', '--silent').then(
        () => true,
        () => false,
      ),
    60000,
  )
  const rag = await lab.service('ragflow', {
    ports: [9380],
    mem: 1980,
    env: {
      DOC_ENGINE: 'elasticsearch',
      METADATA_DB_PROFILE: 'mysql',
      MYSQL_HOST: 'mysql',
      MYSQL_DBNAME: 'rag_flow',
      MYSQL_PASSWORD: sqlPwd,
      ES_HOST: 'es01',
      ELASTIC_PASSWORD: esPwd,
      MINIO_HOST: 'minio',
      MINIO_USER: s3.access,
      MINIO_PASSWORD: s3.password,
      REDIS_PASSWORD: kvPwd,
      KVROCKS_HOST: 'kvrocks',
      NATS_HOST: 'nats',
      ADMIN_DEFAULT_PASSWORD: secret() + 'Z9!',
      SECRET_KEY: secret(),
      REGISTER_ENABLED: '1',
      ENABLE_REGISTER: '1',
      TEI_HOST: 'tei',
      GOMAXPROCS: '2',
      GOMEMLIMIT: '1150MiB',
      ALLOW_ANY_HOST: '1',
      RAGFLOW_INGESTOR_PAGE_CONCURRENCY: '1',
    },
  })
  await live(rag.url + '/api/v1/system/version', 130000, (r) => r.status < 500)
  const base = rag.url + '/api/v1'
  let token = ''
  async function call(method: string, path: string, body?: object) {
    const form = body instanceof FormData
    const resp = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: token } : {}),
        ...(form ? {} : { 'Content-Type': 'application/json' }),
      },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(60000),
    })
    const reply = await resp.json().catch(() => ({ code: resp.status }))
    if (!resp.ok || reply.code !== 0) {
      const reason = String(reply.message || '')
        .replace(/[a-zA-Z0-9_+=.-]{17,}/g, '…')
        .slice(0, 145)
      throw Error(
        path +
          ' · HTTP ' +
          resp.status +
          ' · API ' +
          reply.code +
          ' ' +
          reason +
          ' / ' +
          embedding.names.slice(-4).join(','),
      )
    }
    if (path === '/auth/login') token = resp.headers.get('authorization')!
    return reply.data
  }
  const account = { email: 'quality-' + nonce() + '@example.org', password: secret() + 'Xx2!' }
  await call('POST', '/users', { ...account, nickname: '质量检查' })
  await call('POST', '/auth/login', account)
  assert.ok(token)
  const key = (await call('POST', '/system/tokens')).token
  assert.ok(key)
  const provider = 'OpenAI-API-Compatible',
    name = 'qwen3-embedding'
  await call('PUT', '/providers', { provider_name: provider })
  await call('POST', '/providers/' + provider + '/instances', {
    instance_name: 'Mira',
    api_key: embedding.apiKey,
    base_url: embedding.base,
    region: 'default',
    model_info: [{ model_type: ['embedding'], model_name: name, max_tokens: 2048 }],
  })
  await call('PATCH', '/models/default', {
    model_provider: provider,
    model_instance: 'Mira',
    model_type: 'embedding',
    model_name: name,
  })
  token = 'Bearer ' + key
  async function empty(title: string) {
    const dataset = await call('POST', '/datasets', {
      name: title,
      parse_type: 1,
      parser_id: 'general',
      permission: 'me',
      embedding_model: name + '@Mira@' + provider,
    })
    assert.ok(dataset.id)
    return dataset.id as string
  }
  async function create(title: string, rule: string) {
    const dataset = { id: await empty(title) }
    const path = '/datasets/' + dataset.id + '/documents'
    const data = new FormData()
    data.append('file', new Blob([rule], { type: 'text/plain' }), title + '.txt')
    const uploaded = await call('POST', path, data)
    const doc = uploaded[0]?.id
    assert.ok(doc)
    const chunk = await call('POST', path + '/' + doc + '/chunks', {
      content: rule,
      important_keywords: ['库存', '补货', '牛奶'],
      questions: [],
    })
    assert.ok(chunk.chunk || chunk.id)
    return dataset.id as string
  }
  return { url: rag.url, key, create, empty, embedding }
}
