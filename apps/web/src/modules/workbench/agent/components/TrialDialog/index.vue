<script setup lang="ts">
import Modal from '../../../../../components/Modal/index.vue'
import { liveOf } from '@mira/domain/types'
import { team } from '../../../../../composables/useSession'
import { ui } from '../../../../../composables/useUi'
import { Chat } from '../../../chat/ui'
const p = ui.payload
const a = team.value.agents.find((a) => a.id === p?.id)
const title = a && p?.mode === 'live' ? liveOf(a)?.config.name : a?.draft.name
</script>
<template>
  <Modal :title="title || '试跑 Agent'" :width="590" side flush>
    <Chat v-if="a" :agent="a" :mode="p.mode" />
  </Modal>
</template>
