import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, copyFileSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { check } from '@mira/server/guards'
import { codexVersion } from '@mira/executor/runner/execution'

// Only the statically linked Linux CLI enters the image. No desktop account,
// workstation configuration, package install hook or host credential is copied.
const builds = {
  arm64: [
    'aarch64',
    'UKpOueFYuSQzb9g004tLHgrGbTTBSQ9NVU5AOLxI+urQkaXayKKrEUj5SJtnmdmm8ADSboSICNIT3EUplwoXPA==',
  ],
  x64: ['x86_64', 'l6avzBA53njl5CfebGNa2PN/sYb7QrNMgb598P9SRgpGmemNGVrt3IeW8Ov4ZCsZdMzkoZvl897mBzR+RjzRmg=='],
}
export async function buildWorker(source: string, files: string[], tag: string, env: NodeJS.ProcessEnv) {
  const tmp = mkdtempSync(resolve(tmpdir(), 'mira-worker-image-'))
  try {
    const platform = execFileSync('docker', ['version', '--format', '{{.Server.Arch}}'], {
      env,
      encoding: 'utf8',
    }).trim()
    check(['arm64', 'amd64'].includes(platform), '执行镜像需要 Linux arm64 或 amd64')
    const arch = platform === 'arm64' ? 'arm64' : 'x64'
    const [target, expected] = builds[arch]
    const tar = 'openai-codex-' + codexVersion + '-linux-' + arch + '.tgz'
    const uri = 'https://registry.npmjs.org/@openai/codex/-/codex-' + codexVersion + '-linux-' + arch + '.tgz'
    execFileSync('npm', ['pack', '--prefer-offline', '--ignore-scripts', '--silent', uri], {
      cwd: tmp,
      timeout: 240000,
    })
    const hash = createHash('sha512')
    for await (const chunk of createReadStream(resolve(tmp, tar))) hash.update(chunk)
    check(hash.digest('base64') === expected, 'Codex 安装包校验不一致')
    execFileSync(
      'tar',
      ['-xzf', tar, '--strip-components=4', 'package/vendor/' + target + '-unknown-linux-musl/bin/codex'],
      { cwd: tmp },
    )
    check(statSync(resolve(tmp, 'codex')).isFile(), '缺少 Codex 可执行文件')
    rmSync(resolve(tmp, tar))
    for (const file of files) copyFileSync(resolve(source, file), resolve(tmp, file))
    execFileSync('docker', ['build', '-t', tag, tmp], { env, stdio: 'inherit' })
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}
