import { DatabaseSync } from 'node:sqlite'

export const schemas = {
  installPortal: `PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS requests(
      id TEXT PRIMARY KEY, tenant TEXT NOT NULL, app TEXT NOT NULL, actor TEXT NOT NULL,
      tool TEXT NOT NULL, args TEXT NOT NULL, digest TEXT NOT NULL, created INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS requests_history ON requests(tenant,app,actor,created DESC,id DESC)`,
} as const

export function openPortal(path: string) {
  return new DatabaseSync(path)
}
export function installPortal(db: DatabaseSync) {
  db.exec(schemas.installPortal)
}
