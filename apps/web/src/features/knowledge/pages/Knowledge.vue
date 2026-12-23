<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import { state } from '../../../app/studio'
import EnterpriseLibrary from '../components/EnterpriseLibrary.vue'
const LegacyLibrary = defineAsyncComponent(() => import('../components/LegacyLibrary.vue'))
</script>
<template>
  <EnterpriseLibrary v-if="state.enterprise" />
  <LegacyLibrary v-else />
</template>
