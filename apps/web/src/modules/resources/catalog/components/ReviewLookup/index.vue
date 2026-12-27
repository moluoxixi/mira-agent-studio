<script setup lang="ts">
import { ref, computed } from 'vue'
import { isCapabilityRef, type CapabilityKind, type CapabilityRef } from '@mira/contracts/capabilities'
import { can } from '../../../../../utils/request/platform'
import CapabilityPreview from '../CapabilityPreview/index.vue'

const kind = ref<CapabilityKind>('skill')
const id = ref(''),
  version = ref(1),
  serviceId = ref(''),
  serviceVersion = ref(1)
const target = ref<CapabilityRef>()
const editing = ref(false)
const candidate = computed(() => {
  const ref = {
    kind: kind.value,
    id: id.value.trim(),
    version: version.value,
    ...(kind.value === 'tool'
      ? { serviceId: serviceId.value.trim(), serviceVersion: serviceVersion.value }
      : {}),
  }
  return isCapabilityRef(ref) ? ref : undefined
})
</script>
<template>
  <section class="p-panel p-stack" aria-label="按版本复核说明">
    <h2>按版本复核说明</h2>
    <p v-if="!can('capabilities.describe')" class="p-muted">
      请先申请能力摘要查看权限，获准后可核对确切版本。
    </p>
    <template v-else-if="target">
      <strong v-if="'id' in target">{{ target.id }} · v{{ target.version }}</strong>
      <CapabilityPreview :target="target" @protected="editing = $event" />
      <Btn class="secondary" :why="editing && '请先完成描述修改或收起复核'" @click="target = undefined"
        >更换版本</Btn
      >
    </template>
    <div v-else class="p-row">
      <label class="p-field"
        >类型<select v-model="kind">
          <option value="skill">技能</option>
          <option value="soul">Soul 角色</option>
          <option value="knowledge">知识来源</option>
          <option value="agent">助手</option>
          <option value="service">服务</option>
          <option value="tool">工具</option>
        </select></label
      >
      <label class="p-field">资源标识<input v-model="id" maxlength="96" /></label>
      <label class="p-field">版本<input v-model.number="version" type="number" min="1" /></label>
      <template v-if="kind === 'tool'">
        <label class="p-field">服务标识<input v-model="serviceId" maxlength="96" /></label>
        <label class="p-field">服务版本<input v-model.number="serviceVersion" type="number" min="1" /></label>
      </template>
      <Btn class="secondary" :why="!candidate && '请填写完整的标识与正整数版本'" @click="target = candidate"
        >选定版本</Btn
      >
    </div>
  </section>
</template>
