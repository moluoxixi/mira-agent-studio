import { computed, onMounted, reactive, ref, watch } from 'vue'
import { useLatest } from '../../../../composables/useLatest'
import { can, principal } from '../../../../utils/request/platform'
import { current } from '../../../../router/navigation'
import { useResourceAction } from '../../authoring/public'
import { assetShelf, type Asset, type Compare, type Kind } from '../assets'
import { compareAssets, listAssets, publishAsset } from '../client'

type Editor = {
  dirty: () => boolean
  reset: () => void
  read: (row: Asset) => Promise<void>
  export: (row: Asset) => Promise<void>
}
export function useAssetDesk(kind: Kind, editor: Editor) {
  const items = ref<Asset[]>([])
  const selected = ref<Asset>()
  const active = ref(false)
  const title = ref('')
  const op = useResourceAction(
    () => editor.dirty() || (active.value && title.value !== (selected.value?.title ?? '')),
  )
  const diff = ref<Compare>()
  const before = ref<number>()
  const comparison = useLatest(() => String(before.value))
  watch(
    [principal, selected],
    () => {
      comparison.cancel()
      diff.value = undefined
    },
    { flush: 'sync' },
  )
  const shelf = computed(() => assetShelf(items.value))
  const versions = computed(() =>
    items.value
      .filter((a) => a.id === selected.value?.id && a.state === 'published')
      .sort((a, b) => b.revision - a.revision),
  )
  const previous = computed(() =>
    versions.value.filter((v) => v.revision !== (selected.value?.revision ?? 0)),
  )
  const latest = computed(() => shelf.value.find((a) => a.id === selected.value?.id))
  const owner = computed(() => !selected.value || selected.value.author === principal.value?.actor)
  const readonly = computed(
    () =>
      !active.value ||
      !owner.value ||
      latest.value?.revision !== selected.value?.revision ||
      (!can(kind + 's.save') && !(kind === 'soul' && can('souls.import'))),
  )
  const eligible = computed(() => owner.value && !!selected.value && can(kind + 's.read'))
  const canCompare = computed(() => eligible.value && can(kind + 's.diff'))
  const changed = computed(
    () => op.unsaved || (active.value && title.value !== (selected.value?.title ?? '')),
  )
  function setTitle(value: string) {
    if (!readonly.value && !op.reason) title.value = value
  }
  function setBefore(revision: number | undefined) {
    if (!previous.value.some((row) => row.revision === revision)) return
    before.value = revision
    diff.value = undefined
  }
  function reset() {
    editor.reset()
    active.value = false
    before.value = undefined
    selected.value = undefined
    title.value = ''
  }
  async function select(row?: Asset) {
    reset()
    if (!row) {
      active.value = can(kind + 's.save') || (kind === 'soul' && can('souls.import'))
      return
    }
    selected.value = row
    title.value = row.title
    before.value = previous.value[0]?.revision
    if (eligible.value && (row.state === 'published' || can(kind + 's.draft'))) {
      await editor.read(row)
      op.guard()
      active.value = true
    }
  }
  async function reload(id?: string) {
    reset()
    items.value = []
    items.value = await listAssets(kind)
    op.guard()
    if (id && !shelf.value.some((x) => x.id === id)) throw Error('该资产已不可见，请核对访问范围')
    await select(
      id
        ? shelf.value.find((a) => a.id === id)
        : (shelf.value.find((a) => a.author === principal.value?.actor) ?? shelf.value[0]),
    )
  }
  function open(row?: Asset) {
    if (!op.discard()) return
    return op.run(() => select(row))
  }
  function refresh() {
    if (!op.discard()) return
    return op.run(() => reload(selected.value?.id))
  }
  function publish() {
    const row = selected.value
    if (!row || changed.value || row.state !== 'draft' || op.reason) return
    if (!window.confirm('将「' + row.title + '」修订 ' + row.revision + ' 发布为不可变版本吗？')) return
    return op.submit(async (command) => {
      await publishAsset(command, kind, row)
      await reload(row.id)
    }, '已发布。后续修改仅生成新草稿。')
  }
  function compare() {
    const row = selected.value,
      from = before.value
    if (!row || !from || row.state !== 'published' || !canCompare.value || changed.value || op.reason) return
    return op.run(async () => {
      op.guard()
      const keep = comparison.begin()
      diff.value = undefined
      try {
        const result = await compareAssets(kind, row.id, from, row.revision)
        if (keep()) diff.value = result
      } catch (error) {
        if (keep()) throw error
      }
    })
  }
  function exportVersion() {
    const row = selected.value
    if (!row || !eligible.value || row.state !== 'published' || op.reason) return
    return op.run(() => editor.export(row))
  }
  onMounted(() => op.run(() => reload(current.value.split('/')[1] || undefined)))
  return reactive({
    kind,
    op,
    items,
    active,
    title,
    selected,
    shelf,
    versions,
    previous,
    latest,
    owner,
    readonly,
    eligible,
    canCompare,
    changed,
    before,
    diff,
    setTitle,
    setBefore,
    open,
    refresh,
    reload,
    publish,
    compare,
    exportVersion,
  })
}
export type AssetDesk = ReturnType<typeof useAssetDesk>
