<script setup lang="ts">
import { state } from '../../../../../composables/useSession.ts'
import { legacyPolicy } from '../../client.ts'
import PolicyEditor from '../../components/PolicyEditor/index.vue'
</script>
<template><PolicyEditor :actor="state.me.id" admin review :load="legacyPolicy" /></template>
