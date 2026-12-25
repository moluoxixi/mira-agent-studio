<script setup lang="ts">
import { go } from '../../../../../router/navigation'
defineProps<{ list: string; label: string }>()
</script>
<template>
  <div class="info warn row wrap" role="alert">
    <span class="grow">无法查看这条待办。事项可能已办结、已转交或不在当前团队与账号的可见范围内。</span>
    <button class="text-btn" @click="go('home')">返回待办</button>
    <button class="text-btn" @click="go(list)">{{ label }}</button>
  </div>
</template>
