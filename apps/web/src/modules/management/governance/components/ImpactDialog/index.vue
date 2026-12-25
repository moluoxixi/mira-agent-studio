<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { registerImpactDialog } from '../../../../../utils/request/impact'
import type { ImpactPreview } from '@mira/contracts/impact'
import { data } from '../../../../../composables/useSession'
import Modal from '../../../../../components/Modal/index.vue'
import ImpactDetails from '../ImpactDetails/index.vue'

const preview = ref<ImpactPreview>()
let resolve: ((confirmed: boolean) => void) | undefined
function close(ok = false) {
  const finish = resolve
  resolve = undefined
  preview.value = undefined
  finish?.(ok)
}
onMounted(() =>
  registerImpactDialog(
    (p) =>
      new Promise<boolean>((done) => {
        close()
        preview.value = p
        resolve = done
      }),
  ),
)
watch(
  () => [data.value?.team.id, data.value?.me.id].join('/'),
  () => close(),
)
onBeforeUnmount(() => {
  registerImpactDialog()
  close()
})
</script>
<template>
  <Modal v-if="preview" title="确认变更影响" :width="690" :exit="() => close()">
    <div class="stack">
      <p v-if="preview.changed" role="alert" class="info warn">
        依赖或授权在预览后发生了变化。原确认已失效，请重新核对下方清单。
      </p>
      <div>
        <h3>{{ preview.title }}</h3>
        <p v-if="preview.items.length" class="hint">
          共涉及 {{ preview.items.length }} 项。确认后会通知相关责任人，暂停的计划需核对后手动启用。
        </p>
        <p v-else class="hint">请核对本次变更。仅团队管理员可查看完整依赖，变更后会通知相关责任人。</p>
      </div>
      <ImpactDetails :items="preview.items" :changes="preview.changes" />
    </div>
    <template #footer>
      <button class="secondary" @click="close()">取消</button>
      <button class="primary" @click="close(true)">
        {{ preview.title === '批量回收权限' ? '确认回收所选权限' : '确认变更' }}
      </button>
    </template>
  </Modal>
</template>
