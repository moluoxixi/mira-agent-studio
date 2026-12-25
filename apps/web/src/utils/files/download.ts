import { receiveFile } from './file-transfer'
import { csvText } from '@mira/domain/downloads'
import { team, state } from '../../composables/useSession'
import { attempt } from '../../composables/useUi'
export async function downloadFile(kind: 'original' | 'export', input: object, visible: () => boolean) {
  const id = team.value.id,
    user = state.value.me.id
  return attempt(async () => {
    const file = await receiveFile(kind, user, { ...input, team: id })
    if (visible() && id === team.value.id && user === state.value.me.id) download(file.name, file.blob)
  })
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
  download(name + '.csv', csvText(rows), 'text/csv;charset=utf-8')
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
export { tableData } from '@mira/domain/downloads'
