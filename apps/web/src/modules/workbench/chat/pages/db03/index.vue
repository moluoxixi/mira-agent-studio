<script setup lang="ts">
import { current, go } from '../../../../../router/navigation'
import { SessionDetail } from '../../ui'

const [, target, basisId, reference] = current.value.split('/')
const entry = target === 'job' ? { jobId: basisId } : { agentId: target, basisId, reference }

function openTurn(jobId?: string) {
  go(jobId ? 'chat/job/' + jobId : 'chat')
}
</script>

<template>
  <SessionDetail v-bind="entry" @turn="openTurn" />
</template>
