import { ref, onBeforeUnmount, type Ref } from 'vue'
import { useVisibleCheck } from '../../../shared/composables/useVisibleCheck'
import { libraryEpoch, type PolicyLibrary } from '@mira/domain/knowledge'
import { ui, team, refresh } from '../../../app/studio'
import { checkAccess } from '../api'
type Preview = {
  accessStamp: Ref<string>
  library: Ref<PolicyLibrary | undefined>
  tab: Ref<string>
  selected: Ref<string>
  clear: () => void
}
export function useLibraryAccess({ accessStamp, library, tab, selected, clear }: Preview) {
  const panelVersion = ref(0)
  let disposed = false
  async function checkPreview() {
    if (!library.value && !['复核待办', '原库接入'].includes(tab.value)) return
    if (
      !library.value?.sourceState &&
      !library.value?.homeTeam &&
      !ui.modalCount &&
      tab.value === '文档' &&
      !library.value?.nextPolicyChange
    )
      return
    const stamp = accessStamp.value,
      space = team.value.id
    try {
      const result = await checkAccess(space, selected.value)
      if (disposed || stamp !== accessStamp.value) return
      const revoked = result.epoch !== libraryEpoch(library.value)
      if (revoked || result.changed) {
        if (revoked) clear()
        if (revoked || tab.value === '复核待办' || tab.value === '原库接入') panelVersion.value++
        await refresh(space)
      }
    } catch {
      if (!disposed && stamp === accessStamp.value) {
        clear()
        panelVersion.value++
      }
    }
  }
  useVisibleCheck(checkPreview)
  onBeforeUnmount(() => {
    disposed = true
  })
  return panelVersion
}
