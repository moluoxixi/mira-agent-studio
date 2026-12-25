<script setup lang="ts">
import { defineAsyncComponent } from 'vue'
import { state } from '../../../composables/useSession'
import EnterpriseLibrary from './components/EnterpriseLibrary/index.vue'
const LegacyLibrary = defineAsyncComponent(() => import('./components/LegacyLibrary/index.vue'))
</script>
<template>
  <EnterpriseLibrary v-if="state.enterprise" />
  <LegacyLibrary v-else />
</template>
