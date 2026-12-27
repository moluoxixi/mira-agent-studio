import { existsSync, lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { basename, dirname, join } from 'node:path'
import { absolute } from './config.ts'
import { Failure } from './input.ts'

export function realFile(path: string) {
  return join(realpathSync(dirname(absolute(path))), basename(path))
}

export function identity(path: string, size?: bigint) {
  const stat = lstatSync(path, { bigint: true })
  if (
    stat.isSymbolicLink() ||
    !stat.isFile() ||
    stat.nlink !== 1n ||
    (size !== undefined && stat.size !== size)
  )
    throw Failure.unavailable()
  return stat.dev + ':' + stat.ino
}

/** SQLite owns the live lock. The adjacent marker also excludes Java and offline restore. */
export class Lease {
  readonly path: string
  private readonly marker: string
  private readonly markerKey: string
  private readonly lock: string
  private readonly key: string
  private readonly guard: DatabaseSync
  constructor(file: string) {
    this.path = file + '.writer'
    this.lock = file + '.hono-lease'
    if (existsSync(this.path)) identity(this.path)
    if (existsSync(this.lock)) identity(this.lock)
    this.guard = new DatabaseSync(this.lock)
    try {
      this.key = identity(this.lock)
      this.guard.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; BEGIN EXCLUSIVE')
      this.guard.exec(
        'CREATE TABLE IF NOT EXISTS mira_lease(id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL)',
      )
      const previous = this.guard.prepare('SELECT owner FROM mira_lease WHERE id=1').get()
      if (!previous) {
        if (existsSync(this.path)) throw Failure.unavailable()
        this.guard.prepare('INSERT INTO mira_lease VALUES(1,?)').run(randomUUID())
        this.guard.exec('COMMIT; BEGIN EXCLUSIVE')
      }
      this.marker = String(this.guard.prepare('SELECT owner FROM mira_lease WHERE id=1').get()!.owner)
      if (!/^[a-f0-9-]{36}$/.test(this.marker)) throw Failure.unavailable()
      if (!existsSync(this.path)) writeFileSync(this.path, this.marker, { flag: 'wx', mode: 0o600 })
      this.markerKey = identity(this.path, BigInt(this.marker.length))
      this.verify()
    } catch (error) {
      this.guard.close()
      throw error
    }
  }
  verify() {
    if (
      !this.guard.isTransaction ||
      this.key !== identity(this.lock) ||
      this.markerKey !== identity(this.path, BigInt(this.marker.length)) ||
      readFileSync(this.path, 'utf8') !== this.marker
    )
      throw Failure.unavailable()
  }
  release() {
    try {
      this.verify()
      unlinkSync(this.path)
    } finally {
      this.guard.close()
    }
  }
}
