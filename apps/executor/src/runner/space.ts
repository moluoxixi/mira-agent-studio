import { statfsSync } from 'node:fs'
export function spaceAvailable(dir: string) {
  const fs = statfsSync(dir)
  return fs.bavail * fs.bsize >= 256 * 1024 * 1024
}
