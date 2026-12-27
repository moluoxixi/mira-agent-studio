<script setup lang="ts">
import { ref, watch } from 'vue'
import type { CapabilityPath, CapabilityRef } from '@mira/contracts/capabilities'
import { can } from '../../../../../utils/request/platform'
import { useCapability } from '../../composables/useCapability'
import DescriptionReview from '../DescriptionReview/index.vue'

const props = defineProps<{ target: CapabilityRef; label?: string }>()
const emit = defineEmits<{ protected: [active: boolean] }>()
const { detail, busy, error, inspect, close } = useCapability(() => props.target)
const editing = ref(false)
watch(editing, (value) => emit('protected', value), { flush: 'sync' })
watch(detail, () => {
  editing.value = false
})
function unavailable() {
  close()
  error.value = '当前无法核对来源，请刷新后重新检查版本和权限。'
}
const paths: Record<CapabilityPath, string> = {
  local: '本空间发布',
  copy: '独立副本',
  reference: '受控引用',
  shared: '共享原版',
  deployment: '已投放助手',
  knowledge: '知识来源',
  gateway: '网关登记',
}
</script>

<template>
  <div v-if="can('capabilities.describe')" class="p-stack">
    <div class="p-row">
      <Btn
        class="secondary"
        :why="
          (busy && '正在核对当前版本和授权，完成后可重新查看') || (editing && '请先完成描述修改或收起复核')
        "
        @click="inspect"
      >
        {{ busy ? '核对中…' : detail ? '重新核对' : '查看能力摘要' }}{{ label ? ' · ' + label : '' }}
      </Btn>
      <Btn
        v-if="busy || detail || error"
        class="secondary"
        :why="editing && '请先完成描述修改或收起复核'"
        @click="close"
        >收起</Btn
      >
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <div v-if="detail" aria-live="polite" class="p-stack">
      <div class="p-row">
        <strong>{{ detail.description.title }} · v{{ detail.ref.version }}</strong>
        <span class="p-badge">{{ paths[detail.access.path] }}</span>
      </div>
      <p v-if="detail.definition.title !== detail.description.title" class="p-muted">
        原名称为「{{ detail.definition.title }}」
      </p>
      <p v-if="detail.definition.action">
        {{ detail.definition.effect === 'write' ? '写入' : '只读' }} · {{ detail.definition.action }} ·
        返回字段 {{ detail.definition.fields?.join('、') }}
      </p>
      <p class="p-muted">
        {{
          detail.access.bind
            ? '当前可绑定到助手。'
            : detail.access.copy
              ? '可接收获准的独立副本。'
              : detail.access.request
                ? detail.access.path === 'gateway'
                  ? '请向管理员申请绑定授权。'
                  : '请先接收此版本再核对绑定资格。'
                : '当前仅可查看摘要。'
        }}
      </p>
      <DescriptionReview
        v-if="
          ['local', 'copy', 'knowledge', 'gateway'].includes(detail.access.path) && !('itemId' in detail.ref)
        "
        :key="detail.capabilityId"
        :target="detail.ref"
        @changed="detail.description = $event"
        @protected="editing = $event"
        @unavailable="unavailable"
      />
    </div>
  </div>
</template>
