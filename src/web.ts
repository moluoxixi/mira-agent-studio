import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { api, attempt, team, state, go, refresh, toast } from './studio'
import type { Action, Agent } from '../shared/types'
import { liveOf } from '../shared/types'
import { pendingJob, itemRevision, type WorkList, type ResourceFile } from '../shared/web'

export const conversationLink = (id: string, session?: string) =>
  'chat/' + id + '/' + team.value.id + (session ? '/' + session : '')
export function openChat(id: string, session?: string) {
  go(conversationLink(id, session))
}
export function canUseAgent(a: Agent) {
  const r = liveOf(a),
    user = state.value.me.id
  return (
    !!r &&
    (state.value.role === 'member' ||
      r.audience === 'team' ||
      a.owner === user ||
      (r.members.includes(user) && !a.revoked?.includes(user)))
  )
}
export const online = computed(() => team.value.agents.filter(canUseAgent))
export const acceptFiles = '.txt,.md,.csv,.tsv,.pdf,.docx,.xlsx,.log,.json'
export async function extractFile(file: File): Promise<ResourceFile> {
  if (file.size > 10 * 1024 * 1024) throw Error('每份文件不超过 10 MB')
  const name = file.name,
    bytes = new Uint8Array(await file.arrayBuffer())
  let text = ''
  if (/\.xlsx$/i.test(name)) {
    const { sheetText } = await import('./sheet')
    text = sheetText(bytes)
  } else if (/\.docx$/i.test(name)) {
    const { unzipSync, strFromU8 } = await import('fflate')
    const key = 'word/document.xml'
    const content = unzipSync(bytes, { filter: (f) => f.name === key && f.originalSize <= 8_000_000 })[key]
    if (!content) throw Error('无法读取 Word 正文，或正文超过 8 MB')
    const xml = strFromU8(content)
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('暂不支持含外部实体的 Word 文档')
    const doc = new DOMParser().parseFromString(xml, 'application/xml')
    text = Array.from(doc.getElementsByTagNameNS('*', 'p'))
      .map((p) =>
        Array.from(p.getElementsByTagNameNS('*', 't'))
          .map((t) => t.textContent)
          .join(''),
      )
      .join('\n')
  } else if (/\.pdf$/i.test(name)) {
    const pdf = await import('pdfjs-dist')
    const { default: worker } = await import('pdfjs-dist/build/pdf.worker.min.mjs?url')
    pdf.GlobalWorkerOptions.workerSrc = worker
    const task = pdf.getDocument({
      data: bytes,
      disableFontFace: true,
      stopAtErrors: true,
      useWasm: false,
      cMapUrl: location.origin + '/pdf-cmaps/',
      cMapPacked: true,
    })
    try {
      const doc = await task.promise
      if (doc.numPages > 150) throw Error('PDF 最多 150 页，请分册后再上传')
      for (let p = 1; p <= doc.numPages; p++) {
        const page = await doc.getPage(p)
        const lines = await page.getTextContent()
        text += lines.items.map((v) => ('str' in v ? v.str + (v.hasEOL ? '\n' : ' ') : '')).join('') + '\n'
        page.cleanup()
        if (text.length > 100000) break
      }
    } finally {
      await task.destroy()
    }
  } else if (/\.(txt|md|csv|tsv|json|log)$/i.test(name)) {
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      text = new TextDecoder('gb18030').decode(bytes)
    }
  } else throw Error('请选择 PDF、DOCX、XLSX 或纯文本文件')
  text = text.trim()
  if (!text || text.includes('\0')) throw Error('没有提取到正文，请上传可复制文字的文档')
  if (text.length > 100000) throw Error('单份文档最多 10 万字，请拆分后导入')
  return { name: name.length > 120 ? name.slice(0, 100) + '…' + name.slice(-19) : name, text }
}
export function download(name: string, value: string | Blob, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(value instanceof Blob ? value : new Blob([value], { type }))
  const a = document.createElement('a')
  a.download = name.replace(/[\/\\?%*:|"<>]/g, '_')
  a.href = url
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
export function csv(name: string, rows: unknown[][]) {
  const content = rows
    .map((row) =>
      row
        .map((x) => {
          let s = String(x ?? '')
          if (/^\s*[=+\-@\t\r]/.test(s)) s = "'" + s
          return '"' + s.replace(/"/g, '""') + '"'
        })
        .join(','),
    )
    .join('\r\n')
  download(name + '.csv', '\ufeff' + content, 'text/csv;charset=utf-8')
}
export async function excel(name: string, rows: string[][]) {
  await attempt(async () => {
    const { workbook } = await import('./sheet')
    download(
      name + '.xlsx',
      new Blob([workbook(rows)], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      }),
    )
  })
}
export function tableData(text: string) {
  const result: string[][] = []
  let inside = false
  for (const line of text.split('\n')) {
    if (!line.includes('|')) {
      if (inside) break
      continue
    }
    const row = line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((s) => s.trim())
    if (row.every((v) => /^:?-+:?$/.test(v))) continue
    if (row.length > 1) {
      inside = true
      result.push(row)
    }
  }
  return result.length >= 2 ? result : []
}
export function dateInput(time: number) {
  const d = new Date(time)
  return new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export async function sendA2A(
  teamId: string,
  agent: string,
  text: string,
  contextId?: string,
  messageId: string = crypto.randomUUID(),
) {
  const res = await api('a2a/' + teamId + '/' + agent, {
    jsonrpc: '2.0',
    id: crypto.randomUUID(),
    method: 'SendMessage',
    params: {
      message: { messageId, contextId, role: 'ROLE_USER', parts: [{ text }] },
      configuration: { returnImmediately: true, acceptedOutputModes: ['text/plain'] },
    },
  })
  if (res.error) throw Error(res.error.message)
  const task = res.result?.task
  if (!task?.contextId || !task.id) throw Error('未收到 A2A 任务标识，请先在任务中心核对')
  return { id: task.id, session: task.contextId }
}
export function useWork(session = '', search = ref('')) {
  const view = shallowRef<WorkList>({ jobs: [], items: [], conversations: [], approvals: [] })
  const busy = ref(false),
    ready = ref(false),
    error = ref('')
  const id = team.value.id
  let seq = 0,
    alive = true,
    timer: number
  async function load() {
    const index = ++seq
    clearTimeout(timer)
    try {
      const cached = view.value.items
      const known = cached.length ? Object.fromEntries(cached.map((j) => [j.id, itemRevision(j)])) : undefined
      const next = await api<WorkList>('jobs', {
        op: 'list',
        team: id,
        session,
        search: search.value.trim(),
        known,
      })
      if (!alive || index !== seq || team.value.id !== id) return
      const prev = view.value
      if (next.order) {
        const byId = new Map([...cached, ...next.items].map((j) => [j.id, j]))
        next.items = next.order.map((key) => byId.get(key)!).filter(Boolean)
      }
      view.value = next
      error.value = ''
      if (
        ready.value &&
        (prev.approvals.length !== next.approvals.length ||
          prev.jobs.some(
            (j) =>
              pendingJob(j.status) && !pendingJob(next.jobs.find((t) => t.id === j.id)?.status || 'done'),
          ))
      )
        void refresh(id).catch(() => {})
      return next
    } catch (e) {
      if (alive && index === seq) {
        if ([401, 403, 409].includes((e as { status: number }).status))
          view.value = { jobs: [], items: [], conversations: [], approvals: [] }
        error.value = (e as Error).message
      }
    } finally {
      if (alive && index === seq) {
        ready.value = true
        const running = view.value.jobs.some((j) => ['running', 'queued'].includes(j.status))
        timer = window.setTimeout(load, document.hidden ? 12000 : running ? 550 : 4500)
      }
    }
  }
  watch(search, () => {
    seq++
    clearTimeout(timer)
    timer = window.setTimeout(load, 220)
  })
  onMounted(load)
  onBeforeUnmount(() => {
    alive = false
    clearTimeout(timer)
  })
  async function action(x: Action, success?: string) {
    if (busy.value) return
    busy.value = true
    try {
      return await attempt(async () => {
        const result =
          x.op === 'a2a'
            ? await sendA2A(id, x.agent, x.text, session, x.nonce)
            : await api('jobs', { ...x, team: id })
        if (!alive || team.value.id !== id) return
        await load()
        if (success) toast(success)
        return result
      })
    } finally {
      busy.value = false
    }
  }
  return { view, busy, ready, error, load, action }
}
