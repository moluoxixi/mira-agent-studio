import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { loadSecrets } from '../../apps/api/src/infrastructure/config/secrets.ts'
import { Store } from '../../apps/api/src/infrastructure/storage/store.ts'
import { Lab, secret } from './engine.ts'
import { vault } from './bao.ts'

test(
  'OpenBao KV v2 以只读策略注入密钥，数据库重开后可解密，错误权限和被撤销的凭据不放行',
  { timeout: 240000 },
  async (t) => {
    const lab = new Lab(t)
    const master = randomBytes(32).toString('base64')
    const { source, post, reader, root } = await vault(lab, { MIRA_MASTER_KEY: master })
    const cfg: NodeJS.ProcessEnv = { ...source }
    assert.ok(await loadSecrets(cfg))
    assert.ok(cfg.MIRA_MASTER_KEY === master)
    process.env.MIRA_MASTER_KEY = cfg.MIRA_MASTER_KEY
    const location = join(lab.root, 'check.sqlite')
    const db = new Store(location)
    const account = db.onboard(),
      team = db.profile(account.user).teams[0].id
    const key = secret()
    const ep = String(
      db.execute(account.user, {
        team,
        op: 'connector.save',
        name: '只读服务',
        kind: 'mcp',
        url: 'https://example.test/mcp',
        key,
      }),
    )
    const bytes = db.db.prepare('SELECT secret FROM connections WHERE id=?').get(ep)
    assert.ok(!JSON.stringify(bytes).includes(key) && !JSON.stringify(bytes).includes(master))
    db.db.close()
    assert.ok(!existsSync(join(lab.root, 'connectors.key')))
    const second = new Store(location)
    try {
      assert.ok(second.registry.get(team, ep)?.key === key)
    } finally {
      second.db.close()
    }
    delete process.env.MIRA_MASTER_KEY
    await post('auth/token/revoke', { token: reader }, root, 204)
    await assert.rejects(loadSecrets({ ...source }), /无法载入/)
  },
)
