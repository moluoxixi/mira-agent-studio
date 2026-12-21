import { dirname, resolve } from 'node:path'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { check, uid } from '@mira/runner/guards'

type Docker = (args: string[]) => string
type Pin = { image: string; revision: string }
export const workerTag = 'mira/agent-web:0.4.0'
const valid = (pin: Pin) =>
  typeof pin?.image === 'string' &&
  typeof pin?.revision === 'string' &&
  /^sha256:[0-9a-f]{64}$/.test(pin.image) &&
  /^[0-9a-f]{64}$/.test(pin.revision)
const inspect = (docker: Docker, image: string) => docker(['image', 'inspect', image, '--format', '{{.Id}}'])

// Moving the release tag can delete the last reference to a pinned image.
// Retain both its immutable ID and the original build receipt before switching.
export function retainWorker(folder: string, pin: Pin, docker: Docker) {
  check(valid(pin), '原工作镜像记录格式错误，请检查原安装记录')
  const label = 'mira/agent-web:rollback-' + pin.image.slice(7, 23)
  const old = docker(['image', 'ls', '--quiet', '--no-trunc', '--filter', 'reference=' + label])
  check(!old || old === pin.image, '回退标签已指向其他镜像，请核对原安装记录')
  if (!old) docker(['image', 'tag', pin.image, label])
  check(inspect(docker, label) === pin.image, '原工作镜像保留失败')
  const dir = resolve(folder, 'rollback')
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const path = resolve(dir, pin.image.slice(7) + '-' + pin.revision + '.json')
  if (existsSync(path)) {
    const record = JSON.parse(readFileSync(path, 'utf8'))
    check(
      record.image === pin.image && record.revision === pin.revision,
      '已保存的回退记录与原安装记录不一致',
    )
  } else
    writeFileSync(path, JSON.stringify({ image: pin.image, revision: pin.revision }) + '\n', {
      flag: 'wx',
      mode: 0o600,
    })
  return label
}

export function publishWorker(receipt: string, pin: Pin, docker: Docker) {
  check(valid(pin) && inspect(docker, pin.image) === pin.image, '新工作镜像编号不符')
  const folder = dirname(receipt)
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  if (existsSync(receipt)) {
    const prev: Pin = JSON.parse(readFileSync(receipt, 'utf8'))
    check(valid(prev), '请先核对原工作镜像记录')
    if (prev.image !== pin.image) {
      const available = docker(['image', 'ls', '-a', '--quiet', '--no-trunc']).split('\n')
      if (available.includes(prev.image)) retainWorker(folder, prev, docker)
      else console.warn('本机未找到原工作镜像，旧版回退须使用外部备份。')
    }
  }
  const next = receipt + '.' + uid() + '.next'
  try {
    writeFileSync(next, JSON.stringify(pin) + '\n', { mode: 0o600, flag: 'wx' })
    docker(['image', 'tag', pin.image, workerTag])
    check(inspect(docker, workerTag) === pin.image, '工作镜像标签核对失败，请检查并发安装')
    renameSync(next, receipt)
  } finally {
    rmSync(next, { force: true })
  }
}
