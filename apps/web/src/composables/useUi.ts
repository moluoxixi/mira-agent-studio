import { reactive } from 'vue'
import type { AgentConfig } from '@mira/contracts/agents'
export const ui = reactive({
  fatal: '',
  dialog: '',
  connectionHint: undefined as { team: string; id: string } | undefined,
  payload: null as any,
  compact: localStorage.miraCompact === 'true',
  mobile: false,
  dirty: false,
  skillDirty: false,
  mcpDirty: false,
  modalCount: 0,
  pending: 0,
  toast: '',
  error: false,
  copy: null as AgentConfig | null,
  editorKey: 0,
  layout: localStorage.miraLayout || 'grid',
})
let timer: number
export function toast(msg: string, error = false) {
  ui.toast = msg
  ui.error = error
  clearTimeout(timer)
  timer = window.setTimeout(
    () => {
      ui.toast = ''
    },
    error ? 5000 : 2500,
  )
}
export function show(dialog: string, payload?: unknown) {
  ui.payload = payload
  ui.dialog = dialog
}
export function close() {
  ui.connectionHint = undefined
  ui.dialog = ''
  ui.payload = null
}

export function confirmAction(
  title: string,
  description: string,
  action: () => unknown,
  label = '确定',
  danger = false,
) {
  show('confirm', { title, description, action, label, danger })
}
export async function attempt<T>(fn: () => Promise<T>, { background = false } = {}): Promise<T | undefined> {
  if (!background) ui.pending++
  try {
    return await fn()
  } catch (e) {
    toast(e instanceof Error ? e.message : '无法连接服务，请稍后重试', true)
  } finally {
    if (!background) ui.pending--
  }
}
export async function intoClipboard(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast('已复制到剪贴板')
  } catch {
    toast('复制失败，请手动选择文字复制', true)
  }
}
