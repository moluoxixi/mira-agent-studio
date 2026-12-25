import { computed, ref, shallowRef } from 'vue'
import type { State } from '@mira/domain/types'
export const data = shallowRef<State>()
export const sso = ref(false)
export const enterpriseOnly = ref(false)
export const localEntry = ref(false)
export const gate = ref<'' | 'login' | 'join'>('')
export const state = computed(() => data.value!)
export const team = computed(() => state.value.team)
export const member = (id: string) => team.value.members.find((m) => m.id === id)?.name || '团队成员'
export const modelName = (id: string) => state.value.providers.find((m) => m.id === id)?.name || '模型未连接'
