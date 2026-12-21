import type { ImpactPreview } from '@mira/contracts/impact'
type Dialog = (preview: ImpactPreview) => Promise<boolean>
let dialog: Dialog | undefined
export function registerImpactDialog(handler?: Dialog) {
  dialog = handler
}
export async function confirmImpact(preview: ImpactPreview) {
  if (!dialog || !(await dialog(preview))) throw new Error('已取消变更，原配置保持不变')
  return preview.lock
}
