import { computed, onMounted, reactive, ref } from 'vue'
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
  const changed = computed(
    () => op.unsaved || (active.value && title.value !== (selected.value?.title ?? '')),
  )
  function reset() {
    editor.reset()
    active.value = false
    diff.value = undefined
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
    if (op.discard()) return op.run(() => select(row))
  }
  function refresh() {
    if (op.discard()) return op.run(() => reload(selected.value?.id))
  }
  function publish() {
    const row = selected.value
    if (!row || changed.value || row.state !== 'draft' || op.reason) return
    if (!window.confirm('将「' + row.title + '」修订 ' + row.revision + ' 发布为不可变版本吗？')) return
    return op.submit(async (key) => {
      await publishAsset(key, kind, row)
      await reload(row.id)
    }, '已发布。后续修改仅生成新草稿。')
  }
  function compare() {
    const row = selected.value,
      from = before.value
    if (!row || !from || row.state !== 'published') return
    diff.value = undefined
    return op.run(async () => {
      diff.value = await compareAssets(kind, row.id, from, row.revision)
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
    changed,
    before,
    diff,
    open,
    refresh,
    reload,
    publish,
    compare,
    exportVersion,
  })
}
export type AssetDesk = ReturnType<typeof useAssetDesk>
