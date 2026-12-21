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
