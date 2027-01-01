import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { vaultQueries } from './vault-repository.generated.ts'
import { installVault } from './vault-schema.ts'

test('AI07 · 独立保管库只在有效期内领一次，调用方回滚后仍可原号重试', () => {
  const db = new DatabaseSync(':memory:')
  try {
    installVault(db)
    const repository = vaultQueries(db)
    const entry = { id: 'id', expiry: 200, material: new Uint8Array([1, 2, 3]) }
    assert.equal(repository.addPending(entry).changes, 1)
    assert.equal(repository.removePendingById({ id: entry.id, expiry: 200 }), undefined)
    const claim = { id: entry.id, expiry: 199 }
    db.exec('BEGIN IMMEDIATE')
    assert.deepEqual(repository.removePendingById(claim)?.material, entry.material)
    assert.equal(repository.removePendingById(claim), undefined)
    db.exec('ROLLBACK')
    assert.deepEqual(repository.removePendingById(claim)?.material, entry.material)
    assert.equal(repository.removePendingById(claim), undefined)
    assert.equal(repository.removePendingByIdForFlush({ id: entry.id }).changes, 0)
  } finally {
    db.close()
  }
})
