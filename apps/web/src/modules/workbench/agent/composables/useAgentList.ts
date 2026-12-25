import { ref, computed, watch } from 'vue'
import { statusOf } from '@mira/domain/types'
import { team } from '../../../../composables/useSession'
import { edit } from '../../../../permissions/access'
export function useAgentList() {
  const keyword = ref(''),
    tab = ref('全部'),
    sort = ref('最近更新')
  const tabs = computed(() =>
    edit.value
      ? [
          '全部',
          '已发布',
          '草稿',
          ...(team.value.agents.some((a) => statusOf(a) === '已下架') ? ['已下架'] : []),
        ]
      : ['全部'],
  )
  const count = (t: string) => team.value.agents.filter((a) => t === '全部' || statusOf(a) === t).length
  const agents = computed(() => {
    const list = team.value.agents.filter(
      (a) =>
        (tab.value === '全部' || statusOf(a) === tab.value) &&
        (a.draft.name + ' ' + a.draft.description).toLowerCase().includes(keyword.value.trim().toLowerCase()),
    )
    return list.sort((a, b) =>
      sort.value === '按名称排序'
        ? a.draft.name.localeCompare(b.draft.name, 'zh-CN')
        : sort.value === '最近创建'
          ? b.created - a.created
          : b.updated - a.updated,
    )
  })
  watch(tabs, (values) => {
    if (!values.includes(tab.value)) tab.value = '全部'
  })
  function clearFilters() {
    keyword.value = ''
    tab.value = '全部'
  }
  return { keyword, tab, sort, tabs, count, agents, clearFilters }
}
