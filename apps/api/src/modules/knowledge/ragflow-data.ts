import { smallJson } from '../../infrastructure/upstream.ts'
import type { Endpoint } from '@mira/domain/web'
import type { RemoteDocument } from '@mira/contracts/knowledge'
import { allow, check, text } from '@mira/runner/guards'
import { authorization } from '../connections/public.ts'

const segment = (key: string) => {
  check(/^[a-zA-Z0-9_-]{1,128}$/.test(key), '索引标识格式无效')
  return key
}

// Only fixed service credentials may read a persistent snapshot. A user's
// personal upstream credential must never become a shared copy.
export async function ragflowData(ep: Endpoint, signal: AbortSignal, validate: () => void = () => {}) {
  allow(
    ep.kind === 'ragflow' && ep.datasets?.length === 1 && !ep.target,
    '请选择只含一个数据集的固定 RAGFlow 连接',
  )
  const dataset = segment(ep.datasets[0])
  const base = ep.url.replace(/\/$/, '') + '/api/v1/datasets/' + dataset
  const headers = await authorization(ep, undefined, signal)
  async function call(path: string, method = 'GET', body?: FormData | Record<string, unknown>) {
    if (method !== 'GET') allow(ep.allowIndexing && ep.keySet, '此来源只允许读取')
    signal.throwIfAborted()
    validate()
    const request =
      body instanceof FormData
        ? { headers, body }
        : body
          ? { headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
          : { headers }
    const response = await fetch(base + path, { ...request, method, signal, redirect: 'error' })
    const result = await smallJson(response)
    check(result?.code === 0, 'RAGFlow 操作未完成，请核对数据集、解析器与连接权限', 502)
    return result.data
  }
  async function page(path: string, field: 'docs' | 'chunks', limit: number) {
    const objects: Record<string, unknown>[] = []
    for (let p = 1; p <= Math.ceil(limit / 50) + 1; p++) {
      const data = await call(path + '?page=' + p + '&page_size=50')
      const entries = data?.[field]
      check(Array.isArray(entries), '读取 RAGFlow 索引失败，请确认文档和片段读取权限', 502)
      objects.push(...entries)
      check(objects.length <= limit, '同步规模超过上限，请先整理数据集')
      if (objects.length === Number(data.total) || entries.length < 50) {
        check(data.total == null || objects.length === Number(data.total), '索引不完整，请稍后重试')
        return objects
      }
    }
    check(false, '索引分页未结束')
  }
  async function documents() {
    const seen = new Set<string>()
    return (await page('/documents', 'docs', 400)).map((doc): RemoteDocument => {
      const id = segment(text(doc.id, 128))
      allow((!doc.dataset_id || doc.dataset_id === dataset) && !seen.has(id), '存在其他数据集或重复的文档')
      seen.add(id)
      const run = String(doc.run ?? doc.parse_status ?? '').toUpperCase()
      const progress = Number(doc.progress || 0)
      const chunks = Number(doc.chunk_count ?? doc.chunk_num ?? 0)
      const failed =
        String(doc.status) === '0' || ['4', 'FAIL', 'FAILED', '2', 'CANCEL'].includes(run) || progress < 0
      const state = failed
        ? 'failed'
        : ['1', 'RUNNING'].includes(run)
          ? 'parsing'
          : ['3', 'DONE'].includes(run) || chunks > 0 || progress === 1
            ? 'ready'
            : 'queued'
      return {
        id,
        name: text(doc.name || doc.document_name, 200),
        state,
        progress: Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : undefined,
        chunks,
      }
    })
  }
  async function chunks(remote: string, allowEmpty = false) {
    const entries = await page('/documents/' + segment(remote) + '/chunks', 'chunks', 500)
    check(allowEmpty || entries.length, '文档尚未建立索引，请完成解析后再切换')
    let size = 0
    return entries.map((c) => {
      allow(
        (!c.dataset_id || c.dataset_id === dataset) &&
          (!c.document_id || c.document_id === remote) &&
          c.available !== false &&
          c.available_int !== 0,
        '有片段已停用或超出文档范围',
      )
      const content = text(c.content, 100000)
      size += content.length
      check(size <= 100000, '文档过长，请拆分后再处理')
      return { id: text(c.id || c.chunk_id, 160), content }
    })
  }
  async function upload(name: string, body: string) {
    const form = new FormData()
    form.append('file', new Blob([body], { type: 'text/plain' }), name)
    const docs = await call('/documents', 'POST', form)
    check(Array.isArray(docs) && docs.length === 1, '未能核对上传结果，请刷新', 502)
    const doc = docs[0]
    allow((!doc.dataset_id || doc.dataset_id === dataset) && doc.name === name, '上传结果与目标不符')
    return segment(text(doc.id, 128))
  }
  return {
    dataset,
    documents,
    chunks,
    upload,
    parse: (id: string) => call('/chunks', 'POST', { document_ids: [segment(id)] }),
    remove: (id: string) => call('/documents', 'DELETE', { ids: [segment(id)] }),
  }
}
