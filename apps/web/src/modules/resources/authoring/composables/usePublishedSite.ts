import { ref, watch } from 'vue'
import type { Frame } from '../manifest.ts'

type Read = (siteId: string, version: number, signal: AbortSignal, html: string) => Promise<Frame>

// The iframe cannot receive platform credentials. Revalidate its immutable version in the trusted parent.
export function usePublishedSite(read: Read, unavailable?: (page: Frame) => void) {
  const frame = ref<Frame>()
  const published = ref(false)
  const stock = ref<{ sku: string; quantity: number }>()
  let probe: AbortController | undefined

  function clearFrame() {
    frame.value = undefined
    stock.value = undefined
    published.value = false
  }

  async function recheck() {
    const page = frame.value
    if (!page || !published.value || probe) return
    const current = new AbortController()
    probe = current
    try {
      const confirmed = await read(
        page.siteId,
        page.version,
        AbortSignal.any([current.signal, AbortSignal.timeout(4000)]),
        page.html,
      )
      if (
        confirmed.siteId === page.siteId &&
        confirmed.liveVersion === page.version &&
        confirmed.version === page.version &&
        confirmed.sku === page.sku &&
        confirmed.html === page.html
      )
        return
    } catch {
      // Loss of membership, withdrawal and an unreachable authority all close the cached view.
    } finally {
      if (probe === current) probe = undefined
    }
    if (current.signal.aborted || frame.value !== page || !published.value) return
    clearFrame()
    unavailable?.(page)
  }

  watch(
    () => (published.value ? frame.value : undefined),
    (page, _, dispose) => {
      if (!page) return
      const timer = setInterval(() => void recheck(), 5000)
      dispose(() => {
        clearInterval(timer)
        probe?.abort()
        probe = undefined
      })
    },
    { flush: 'sync' },
  )
  return { frame, stock, published, clearFrame, recheck }
}
