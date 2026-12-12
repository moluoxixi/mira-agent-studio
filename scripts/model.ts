import { mkdirSync, existsSync, createReadStream, renameSync, unlinkSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
const dir = resolve('.data/models')
mkdirSync(dir, { recursive: true })
const embedding = process.argv.includes('--embedding')
const larger = process.argv.includes('--4b')
const path = resolve(
  dir,
  embedding ? 'qwen-embedding.gguf' : larger ? 'qwen-local-4b.gguf' : 'qwen-local.gguf',
)
const checksum = embedding
  ? '06507c7b42688469c4e7298b0a1e16deff06caf291cf0a5b278c308249c3e439'
  : larger
    ? '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4'
    : 'aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223'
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
        embedding
          ? 'https://huggingface.co/Qwen/Qwen3-Embedding-0.6B-GGUF/resolve/main/Qwen3-Embedding-0.6B-Q8_0.gguf'
          : larger
            ? 'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/e87f176479d0855a907a41277aca2f8ee7a09523/Qwen3.5-4B-Q4_K_M.gguf'
            : 'https://huggingface.co/unsloth/Qwen3.5-2B-GGUF/resolve/main/Qwen3.5-2B-Q4_K_M.gguf',
      ],
      { stdio: 'inherit' },
    )
    if (!(await valid(tmp))) throw new Error('模型校验失败')
    renameSync(tmp, path)
  } finally {
    if (existsSync(tmp)) unlinkSync(tmp)
  }
}
console.log(
  (embedding ? 'Qwen3-Embedding-0.6B' : larger ? 'Qwen3.5-4B' : 'Qwen3.5-2B') + ' 已就绪，SHA-256 校验通过。',
)
