import { smallJson } from '../upstream.ts'
import { readFileSync, statSync } from 'node:fs'
import { safeUrl } from '../../modules/connections/public.ts'
import { AppError, check } from '@mira/runner/guards'

// KV entries are constrained to secrets. A secret cannot select a host, change the
// sandbox, grant a user permissions, or set arbitrary child process environment.
const names = new Set([
  'MIRA_MASTER_KEY',
  'MIRA_OIDC_CLIENT_SECRET',
  'MIRA_BROKER_KEY',
  'RESPONSES_API_KEY',
  'MIRA_S3_SECRET',
  'MIRA_PG_PASSWORD',
  'MIRA_REDIS_PASSWORD',
  'MIRA_LANGFUSE_SECRET',
  'MIRA_OTLP_TOKEN',
])

export async function loadSecrets(env: NodeJS.ProcessEnv = process.env) {
  const url = env.MIRA_BAO_URL
  if (!url && !env.MIRA_BAO_TOKEN && !env.MIRA_BAO_TOKEN_FILE && !env.MIRA_BAO_PATH) return false
  check(url && new URL(safeUrl(url)).origin === url, '请设置完整的 OpenBao 源地址')
  const path = env.MIRA_BAO_PATH
  check(
    path && /^[a-zA-Z0-9_-]+\/data\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(path),
    '请检查 OpenBao KV v2 路径',
  )
  const file = env.MIRA_BAO_TOKEN_FILE
  check(Boolean(file) !== Boolean(env.MIRA_BAO_TOKEN), '请只设置一种 OpenBao 访问凭据')
  let token = env.MIRA_BAO_TOKEN
  delete env.MIRA_BAO_TOKEN
  try {
    if (file) {
      const meta = statSync(file)
      check(meta.isFile() && meta.size < 8192 && !(meta.mode & 0o077), '请限制 OpenBao 凭据文件的读取权限')
      token = readFileSync(file, 'utf8').trim()
    }
    check(token && /^[\x21-\x7e]{10,8192}$/.test(token), 'OpenBao 访问凭据格式不正确')
    const value = await smallJson(
      await fetch(url + '/v1/' + path, {
        headers: { 'X-Vault-Token': token },
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      }),
      65536,
    )
    const next = value?.data?.data
    check(next && typeof next === 'object' && !Array.isArray(next) && Object.keys(next).length > 0)
    for (const [k, v] of Object.entries(next)) {
      check(
        names.has(k) &&
          !env[k] &&
          typeof v === 'string' &&
          v.length > 0 &&
          v.length <= 8192 &&
          !/[\r\n\0]/.test(v),
        '密钥字段重复或不受支持',
      )
      if (k === 'MIRA_MASTER_KEY')
        check(Buffer.from(v, 'base64').length === 32 && Buffer.from(v, 'base64').toString('base64') === v)
    }
    Object.assign(env, next)
    return true
  } catch {
    throw new AppError(
      '无法载入 OpenBao 密钥。请核对 KV v2 地址、只读权限和密钥字段，勿在环境中重复设置。',
      503,
    )
  }
}
