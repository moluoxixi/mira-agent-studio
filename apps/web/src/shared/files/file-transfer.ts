import { toRaw } from 'vue'
import type { ResourceFile } from '@mira/contracts/files'

const originals = new WeakMap<ResourceFile, File>()
export const hasOriginal = (resource: ResourceFile) => originals.has(toRaw(resource))
export function extracted(file: File, resource: ResourceFile) {
  originals.set(resource, file)
  return resource
}
async function upload(user: string, team: string, resource: ResourceFile, kind: 'attachment' | 'document') {
  const file = originals.get(toRaw(resource))
  if (!file) return
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(resource.text.trim()))
  const hash = Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('')
  const name = file.name.length > 120 ? file.name.slice(0, 100) + '…' + file.name.slice(-19) : file.name
  const response = await fetch('/api/files/upload', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Mira-User': user,
      'X-Mira-Team': team,
      'X-Mira-Name': encodeURIComponent(name),
      'X-Mira-Kind': kind,
      'X-Mira-Text-SHA256': hash,
    },
    body: file,
  })
  const data = await response.json()
  if (!response.ok || !data.upload) throw new Error(data.message || '原件未上传，请重新提交')
  return data.upload as string
}

type Submission = { team: string; op: string; files?: ResourceFile[]; sourceFile?: ResourceFile }
// Upload only at submission. A review/impact confirmation must reuse its
// original tickets. No File or binary data is serialized into JSON.
export async function submitFiles<T>(
  endpoint: string,
  params: unknown,
  user: string,
  send: (body: unknown) => Promise<T>,
) {
  const p = params as Submission
  const attachment =
    ((endpoint === 'jobs' && p.op === 'send') ||
      (endpoint === 'staff' && ['create', 'run'].includes(p.op))) &&
    p.files?.length
  const document = endpoint === 'action' && p.op === 'kb.save' && p.sourceFile
  if (!document && !attachment) return send(params)
  const uploads: string[] = []
  try {
    if (document) {
      const { sourceFile, ...body } = p
      const id = await upload(user, p.team, sourceFile!, 'document')
      if (!id) throw Error('原件已失效，请重新选择文件')
      uploads.push(id)
      return await send({ ...body, upload: id })
    }
    const files = []
    for (const f of [...p.files!]) {
      const id = await upload(user, p.team, f, 'attachment')
      if (id) uploads.push(id)
      files.push({ name: f.name, text: f.text, upload: id })
    }
    return await send({ ...p, files })
  } finally {
    // A lost response or a nonce replay may leave unclaimed uploads. The
    // server can only discard unbound tickets belonging to this login.
    if (uploads.length)
      await fetch('/api/files/discard', {
        method: 'POST',
        headers: { 'X-Mira-User': user, 'Content-Type': 'application/json' },
        body: JSON.stringify({ uploads }),
      })
        .then((r) => r.body?.cancel())
        .catch(() => {})
  }
}
export async function receiveFile(kind: 'original' | 'export', user: string, input: object) {
  const response = await fetch('/api/files/' + kind, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Mira-User': user },
    body: JSON.stringify(input),
  })
  if (!response.ok) throw Error((await response.json()).message || '下载失败，请稍后重试')
  const name = response.headers.get('content-disposition')?.split("filename*=UTF-8''")[1]
  if (!name) throw Error('无法确认下载文件名')
  return { name: decodeURIComponent(name), blob: await response.blob() }
}
