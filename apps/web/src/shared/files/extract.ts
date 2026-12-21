import { extracted } from './file-transfer.ts'
import type { ResourceFile } from '@mira/contracts/files'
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
  return extracted(file, {
    name: name.length > 120 ? name.slice(0, 100) + '…' + name.slice(-19) : name,
    text,
  })
}
