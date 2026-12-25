import type { SkillDraftSummary } from '@mira/contracts/skills'
import { ref, watch, computed } from 'vue'
import { ui, show, close, confirmAction, toast, attempt } from '../../../../composables/useUi'
import { state, team } from '../../../../composables/useSession'
import { useLatest } from '../../../../composables/useLatest'
import { draftRequest } from '../client'

export function useSkillDrafts(published: (id: string) => void) {
  const own = ref<SkillDraftSummary[]>([])
  const key = () => [team.value.id, state.value.me.id].join('/')
  const listing = useLatest(key)
  const opening = useLatest(key)
  const failed = ref(false)
  async function refresh() {
    const current = listing.begin()
    const response = await attempt(() => draftRequest({ op: 'list' }), { background: true })
    if (!current()) return
    failed.value = !response
    if (response) own.value = response.drafts
  }
  watch(
    [key, () => ui.dialog],
    ([id, dialog], previous) => {
      if (id !== previous?.[0]) own.value = []
      if (!dialog) void refresh()
    },
    { immediate: true, flush: 'post' },
  )
  async function resume(summary: SkillDraftSummary) {
    const current = opening.begin()
    const response = await attempt(() => draftRequest({ op: 'open', id: summary.id }))
    if (!current() || ui.dialog) return
    if (!response) {
      await refresh()
      return
    }
    if (response.draft.source && !team.value.skills.some((s) => s.id === response.draft.source)) {
      toast('请刷新页面后重新打开关联的技能', true)
      return
    }
    show('skill', { id: response.draft.source, draft: response.draft, published })
  }
  function discard(item: SkillDraftSummary) {
    confirmAction(
      '删除「' + item.name + '」的个人草稿？',
      '删除后无法找回草稿中的文件。已发布版本不受影响。',
      async () => {
        const result = await attempt(() => draftRequest({ op: 'discard', id: item.id, at: item.at }))
        if (result?.discarded) {
          close()
          toast('已删除个人草稿')
        }
      },
      '删除草稿',
      true,
    )
  }
  const busy = computed(() => (ui.pending ? '当前操作完成后可以继续' : ''))
  return { own, resume, discard, failed, refresh, busy }
}
