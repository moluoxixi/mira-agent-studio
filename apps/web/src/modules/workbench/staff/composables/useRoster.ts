import { computed, ref, type Ref } from 'vue'
import type { StaffBoard } from '@mira/domain/staff'
export function useRoster(board: Ref<StaffBoard | undefined>) {
  const search = ref('')
  const visible = computed(() => {
    const key = search.value.trim().toLowerCase()
    return (
      board.value?.roster.filter((e) =>
        [e.name, e.code, e.department, e.title].join(' ').toLowerCase().includes(key),
      ) || []
    )
  })
  const showCurrent = computed(() => visible.value.some((e) => e.id === board.value?.current))
  return { search, visible, showCurrent }
}
