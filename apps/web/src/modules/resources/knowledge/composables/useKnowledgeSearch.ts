import { ref } from 'vue'
import { PlatformError, principal, requestId } from '../../../../utils/request/platform.ts'
import { libraryStatus, search, type Status } from '../enterprise.ts'

export function useKnowledgeSearch(signal: AbortSignal, assistant?: () => string | undefined) {
  const owner = principal.value
  const pending = ref('')
  let lastChat: { key: string; query: string; id: string } | undefined
  function guard(basisId?: string) {
    if (signal.aborted || principal.value !== owner || assistant?.() !== basisId)
      throw new PlatformError(409, 'STALE_SCOPE')
  }
  async function scope() {
    const basisId = assistant?.()
    if (assistant && !basisId) throw Error('请先选择当前已授权使用知识的助手')
    if (!owner?.space) throw Error('请在已授权的业务空间内检索')
    const identity = [owner.tenant, owner.actor, owner.identityEpoch, owner.space, basisId]
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(identity)))
    guard(basisId)
    const key =
      'mira.search.' + Array.from(new Uint8Array(bytes), (v) => v.toString(16).padStart(2, '0')).join('')
    return { key, basisId }
  }
  function read(key: string) {
    let id: string
    try {
      id = localStorage.getItem(key) ?? ''
    } catch {
      throw Error('无法读取检索原号，请允许本地存储后再核对')
    }
    if (id && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
      throw Error('无法确认上次检索的原号，请联系管理员核对')
    pending.value = id
    return id
  }
  async function restore() {
    return read((await scope()).key)
  }
  async function run(query?: string, status?: Status) {
    const { key, basisId } = await scope()
    let id = read(key)
    let input: Parameters<typeof search>[1] = { lookupOnly: true }
    if (query !== undefined) {
      if (id) throw Error('请先按原号核对上次检索')
      query = query.trim()
      if (!query) throw Error('请输入检索内容')
      const source = status ?? (await libraryStatus(signal))
      guard(basisId)
      if (source.state !== 'ready' || source.canSearch === false)
        throw Error('当前知识源不可检索，请核对连接状态和访问范围')
      if (read(key)) throw Error('请先按原号核对上次检索')
      if (lastChat?.key === key && lastChat.query === query) id = lastChat.id
      else {
        input = { query, expectedRevision: source.revision }
        id = requestId()
      }
      try {
        localStorage.setItem(key, id)
      } catch {
        throw Error('无法保存检索原号，请允许本地存储后再检索')
      }
      if (read(key) !== id) throw Error('无法保存检索原号，请核对本地存储和其他页面的待核记录')
      if (assistant) lastChat = { key, query, id }
    }
    if (!id) throw Error('当前没有待核对的检索')
    function clear() {
      if (localStorage.getItem(key) === id) localStorage.removeItem(key)
      read(key)
    }
    try {
      guard(basisId)
      const hits = await search(id, input, signal, basisId)
      guard(basisId)
      clear()
      return hits
    } catch (error) {
      if (!(error instanceof PlatformError)) throw error
      if (error.code === 'NOT_VISIBLE')
        throw Error('暂时无法读取原记录，请稍后按原号核对或联系管理员核对费用')
      if (
        ['FORBIDDEN', 'RECONFIRM_REQUIRED', 'SOURCE_MISMATCH'].includes(error.code) ||
        ('query' in input &&
          ['INVALID_REQUEST', 'BUDGET_EXCEEDED', 'PRICE_UNAVAILABLE', 'BUDGET_UNAVAILABLE'].includes(
            error.code,
          ))
      ) {
        if (lastChat?.id === id) lastChat = undefined
        clear()
      }
      throw error
    }
  }
  return {
    pending,
    restore,
    start: (query: string, status?: Status) => run(query, status),
    lookup: () => run(),
  }
}
