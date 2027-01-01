import { mkdirSync, existsSync, createReadStream, renameSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
const dir = resolve('.data/models')
mkdirSync(dir, { recursive: true })
const path = resolve(dir, 'qwen-local.gguf')
const checksum = 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223'
async function valid(file: string) {
  const hash = createHash('sha256')
  for await (const b of createReadStream(file)) hash.update(b)
  return hash.digest('hex') === checksum
}
if (existsSync(path)) {
  if (!(await valid(path))) throw new Error('已有模型的校验值与预期不一致，请先检查本地文件。')
} else {
  const tmp = resolve(dir, 'download-' + process.pid + '.part')
  if (existsSync(tmp)) throw new Error('下载目录内有同名文件')
  try {
    execFileSync(
      'curl',
      [
        '-fL',
        '--retry',
        '2',
        '-o',
        tmp,
        'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf',
      ],
      { stdio: 'inherit' },
    )
    if (!(await valid(tmp))) throw new Error('模型校验失败')
    renameSync(tmp, path)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}
console.log('Qwen3.5-2B 已就绪，SHA-256 校验通过。')
