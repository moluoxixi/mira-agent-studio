import { DatabaseSync } from 'node:sqlite'

export const vaultSchema = `CREATE TABLE IF NOT EXISTS pending(id TEXT PRIMARY KEY,expiry INTEGER NOT NULL,material BLOB NOT NULL) STRICT;
         CREATE INDEX IF NOT EXISTS pending_expiry ON pending(expiry,id)`

export function openVault(path: string) {
  return new DatabaseSync(path)
}
export function configureVault(db: DatabaseSync) {
  db.exec('PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON')
}
export function hasVault(db: DatabaseSync) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='pending'").get()
}
export function installVault(db: DatabaseSync) {
  db.exec(vaultSchema)
}
export function tryVault(db?: DatabaseSync) {
  db?.exec('PRAGMA busy_timeout=0')
}
export function waitForVault(db?: DatabaseSync) {
  db?.exec('PRAGMA busy_timeout=5000')
}
