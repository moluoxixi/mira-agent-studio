<script setup lang="ts">
import { NInput } from 'naive-ui'
import FilePicker from '../../../../../components/FilePicker/index.vue'
import { computed, ref } from 'vue'
import { Save } from '@lucide/vue'
import { can, requestId } from '../../../../../utils/request/platform'
import { useAssetDesk, download } from '../../../catalog/public'
import { AssetShelf } from '../../../catalog/ui'
import { openSoul, saveSoul } from '../../client'
import { loadSoul, soulFile, validateSoul } from '../../soul'

const body = ref(''),
  previous = ref('')
const imported = ref(false)
const desk = useAssetDesk('soul', {
  dirty: () => body.value !== previous.value || imported.value,
  reset: () => {
    body.value = previous.value = ''
    imported.value = false
  },
  read: async (row) => {
    body.value = previous.value = await openSoul(row)
  },
  export: async (row) => {
    const text = await openSoul(row, true)
    desk.op.guard()
    download(soulFile(text), 'SOUL.md')
  },
})
const blocked = computed(
  () =>
    desk.op.reason ||
    (!desk.title.trim() && '请先填写角色名称') ||
    validateSoul(body.value) ||
    (!desk.changed && '请先修改角色内容或选择 SOUL.md 文件') ||
    (!imported.value && !can('souls.save') && '请通过导入文件建立角色，或向管理员申请编辑权限'),
)
async function pick(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || desk.op.reason) return
  await desk.op.run(async () => {
    const text = await loadSoul(file)
    desk.op.guard()
    if (
      body.value &&
      body.value !== text &&
      !window.confirm('用文件内容替换当前编辑区文字吗？只有保存后才会生成新修订。')
    )
      return
    body.value = text
    imported.value = true
    if (!desk.title && file.name.toLowerCase() !== 'soul.md') desk.title = file.name.slice(0, -3)
  })
}
function save() {
  if (blocked.value) return
  const title = desk.title.trim(),
    text = body.value,
    rev = desk.selected?.revision ?? 0,
    id = desk.selected?.id ?? requestId(),
    fromFile = imported.value
  if (fromFile && rev && !window.confirm('确认用本次导入内容覆盖当前草稿吗？已发布版本将保留。')) return
  return desk.op.submit(async (command) => {
    await saveSoul(command, id, title, text, rev, fromFile)
    await desk.reload(id)
  }, '角色草稿已保存。确认后可发布此修订。')
}
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>Soul 角色库</h1>
        <p>定义助手的职责、表达方式和工作边界，按版本复用。</p>
      </div>
    </header>
    <AssetShelf :desk="desk">
      <div class="p-row p-between">
        <label for="soul-body"
          ><strong>SOUL.md</strong>{{ !desk.readonly && can('souls.save') ? '（必填）' : '' }}</label
        >
        <span class="p-muted">{{ body.length }} / 6000 字</span>
      </div>
      <NInput
        type="textarea"
        v-model:value="body"
        :rows="16"
        maxlength="6000"
        :readonly="desk.readonly || !can('souls.save') || !!desk.op.reason"
        placeholder="说明角色的服务对象、应遵循的规则，以及哪些情况需要人工确认。"
        :input-props="{ id: 'soul-body', required: !desk.readonly && can('souls.save') }"
      />
      <div
        v-if="!desk.readonly || (can('souls.import') && desk.latest?.revision === desk.selected?.revision)"
        class="p-row p-between"
      >
        <label v-if="can('souls.import') && !desk.op.reason" class="p-field import"
          >从 SOUL.md 导入
          <FilePicker accept=".md,text/markdown" @change="pick" />
        </label>
        <div class="p-row">
          <span v-if="desk.changed" class="p-muted">未保存</span>
          <Btn type="primary" :why="blocked" @click="save"
            ><Save :size="16" aria-hidden="true" />{{ imported ? '确认导入并保存' : '保存草稿' }}</Btn
          >
        </div>
      </div>
    </AssetShelf>
  </div>
</template>
<style scoped>
:deep(textarea) {
  font-family: ui-monospace, Menlo, monospace;
  line-height: 1.8;
}
.import {
  max-width: min(340px, 100%);
}
</style>
