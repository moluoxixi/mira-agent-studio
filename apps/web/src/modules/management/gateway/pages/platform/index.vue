<script setup lang="ts">
import { can, principal } from '../../../../../utils/request/platform.ts'
import { platformPolicy } from '../../client.ts'
import { managementFor } from '../../approval.ts'
import OrderReview from '../../components/OrderReview/index.vue'
import PolicyEditor from '../../components/PolicyEditor/index.vue'
</script>
<template>
  <div class="p-page">
    <OrderReview
      v-if="
        principal?.space &&
        ['enterprise.read', 'enterprise.review', 'onboarding.readResult', 'onboarding.reviewOrder'].every(can)
      "
    />
    <PolicyEditor
      v-if="principal"
      :actor="principal.actor"
      :rights="managementFor(can)"
      :load="platformPolicy"
    />
  </div>
</template>
