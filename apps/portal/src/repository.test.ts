import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { portalQueries } from './repository.generated.ts'
import { installPortal, openPortal } from './schema.ts'

test('AI07 · 门户重开按租户、应用、经办人取同时间最新 30 条，仅返回受限投影', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-portal-reopen-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'requests.sqlite')
  const scope = { tenant: 'one', app: 'app', actor: 'person' }
  const input = { ...scope, tool: 'order', args: '{}', digest: 'sample', created: 100 }
  const first = openPortal(path)
  try {
    installPortal(first)
    const repository = portalQueries(first)
    for (let i = 0; i < 40; i++) repository.addRequests({ ...input, id: String(i).padStart(2, '0') })
    for (const field of ['tenant', 'app', 'actor']) {
      repository.addRequests({ ...input, [field]: 'other', id: 'outside' + field, created: 101 })
    }
    assert.throws(() =>
      repository.addRequests({ ...input, id: 'invalid', created: Number.MAX_SAFE_INTEGER + 1 }),
    )
    const extended = { ...input, id: 'unexpected', secret: 'sample' }
    assert.throws(() => repository.addRequests(extended))
  } finally {
    first.close()
  }
  const db = openPortal(path)
  try {
    installPortal(db)
    const repository = portalQueries(db)
    const rows = repository.listRequestsByTenantAppActor(scope)
    assert.deepEqual(
      rows.map((r) => r.id),
      Array.from({ length: 30 }, (_, i) => String(39 - i)),
    )
    assert.deepEqual(Object.keys(rows[0]), ['id', 'tool', 'args', 'digest'])
    assert.deepEqual(repository.listRequestsByTenantAppActor({ ...scope, actor: '' }), [])
  } finally {
    db.close()
  }
})
