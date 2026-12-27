<script setup lang="ts">
import { can, principal } from '../../../../../utils/request/platform.ts'
import { platformPolicy } from '../../client.ts'
import { managementFor } from '../../approval.ts'
import PolicyEditor from '../../components/PolicyEditor/index.vue'
</script>
<template>
  <div class="p-page">
    <PolicyEditor
      v-if="principal"
      :actor="principal.actor"
      :rights="managementFor(can)"
      :admin="can('enterprise.admin')"
      :review="can('enterprise.review')"
      :load="platformPolicy"
    />
  </div>
</template>
