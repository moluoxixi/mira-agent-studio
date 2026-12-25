import { computed } from 'vue'
import { canPublish, isEditor } from '@mira/domain/types'
import { state } from '../composables/useSession'
export const admin = computed(() => state.value.role === 'owner')
export const edit = computed(() => isEditor(state.value.role))
export const publish = computed(() => canPublish(state.value.role))
