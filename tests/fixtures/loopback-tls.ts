import assert from 'node:assert/strict'
import type { TestContext } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// The channel requires HTTPS even on loopback. Trust only this test's in-memory certificate.
export function certificate(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-local-tls-'))
  t.diagnostic('本机 HTTPS 验收目录 ' + dir)
  try {
    writeFileSync(
      join(dir, 'cert.cnf'),
      '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=IP:127.0.0.1\n',
    )
    const cert = execFileSync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-nodes',
        '-days',
        '1',
        '-config',
        'cert.cnf',
        '-keyout',
        'server.key',
      ],
      { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' },
    )
    return { cert, key: readFileSync(join(dir, 'server.key')) }
  } finally {
    assert.ok(readdirSync(dir).every((file) => ['cert.cnf', 'server.key'].includes(file)))
    rmSync(dir, { recursive: true })
  }
}
