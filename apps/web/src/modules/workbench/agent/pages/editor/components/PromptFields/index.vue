<script setup lang="ts">
import { ref, computed } from 'vue'
import { NotebookPen } from '@lucide/vue'
import SoulPicker from '../SoulPicker/index.vue'
import type { AgentConfig } from '@mira/contracts/agents'
import { active } from '../../../../../../../router/navigation'
import { team } from '../../../../../../../composables/useSession'
import { act } from '../../../../../../../composables/useWorkspace'
import { ui, toast } from '../../../../../../../composables/useUi'
import { download } from '../../../../../../../utils/files/download'
import Modal from '../../../../../../../components/Modal/index.vue'

const { config } = defineProps<{ config: AgentConfig }>()
const source = computed(() => team.value.prompts?.find((p) => p.scope === 'team' && p.id === config.soul?.id))
const soulFile = ref<HTMLInputElement>()
async function readSoul(input: Event) {
  const el = input.target as HTMLInputElement
  const file = el.files?.[0]
  el.value = ''
  if (!file) return
  const before = config.prompt
  const scope = team.value.id
  const agent = active.value?.id
  try {
    if (file.size > 24003) throw Error()
    const data = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    if (scope !== team.value.id || agent !== active.value?.id || !soulFile.value) return
    if (before !== config.prompt) return toast('读取期间已编辑 Soul，请重新导入', true)
    if (!data.trim() || data.length > 6000 || data.includes('\0')) throw Error()
    if (before.trim() && !confirm('用文件内容覆盖当前草稿的 Soul？已发布版本不受影响。')) return
    delete config.soul
    config.prompt = data
  } catch {
    toast('请选择非空的 UTF-8 文本文件，Soul 最多 6000 个字符', true)
  }
}
const choice = ref<'' | 'templates' | 'savePrompt'>('')
const promptName = ref(''),
  promptScope = ref('personal')
function saveAsPrompt() {
  promptName.value = config.name || ''
  promptScope.value = 'personal'
  choice.value = 'savePrompt'
}
async function savePrompt() {
  if (
    await act(
      { op: 'prompt.save', name: promptName.value, body: config.prompt, scope: promptScope.value },
      '已保存到 Soul 角色库',
    )
  )
    choice.value = ''
}
function detach() {
  delete config.soul
}
</script>
<template>
  <section class="stack">
    <div class="row wrap">
      <h3 class="grow">Soul · 角色提示词<i class="req">*</i></h3>
      <button class="text-btn" @click="choice = 'templates'"><NotebookPen />选择 Soul</button>
    </div>
    <div v-if="config.soul" class="row wrap">
      <strong>{{ source?.name || '来源已删除，保留正文' }} · v{{ config.soul.v }}</strong>
      <small v-if="source && source.versions.length > config.soul.v"
        >有 v{{ source.versions.length }} 可选</small
      >
      <button class="text-btn push" @click="detach">改为自定义</button>
    </div>
    <label class="field">
      <span
        >{{ config.soul ? '手动修改将解除版本关联' : '自定义正文'
        }}<b>{{ config.prompt.length }} / 6000</b></span
      >
      <textarea
        class="prompt"
        rows="6"
        v-model="config.prompt"
        aria-label="Soul 角色提示词"
        @input="detach"
        maxlength="6000"
        placeholder="你是谁？你要完成什么任务？请说明回答方式、边界和需要遵守的规则。"
      />
    </label>
    <div class="row wrap prompt-tools">
      <input
        hidden
        type="file"
        ref="soulFile"
        accept=".md,.txt,text/markdown,text/plain"
        @change="readSoul"
      />
      <button class="text-btn" @click="soulFile?.click()">导入 SOUL.md</button>
      <Btn
        class="text-btn"
        :why="!config.prompt.trim() ? '填写 Soul 后可导出' : ''"
        @click="download('SOUL.md', config.prompt, 'text/markdown;charset=utf-8')"
        >导出</Btn
      >

      <Btn
        class="text-btn"
        :why="!config.prompt.trim() ? '填写角色提示词后可保存 Soul' : ''"
        @click="saveAsPrompt"
        >存为 Soul</Btn
      >
    </div>
    <label class="field"
      ><span>示例问题</span
      ><input
        v-model="config.starter"
        maxlength="500"
        placeholder="为使用者提供一个可以直接提问的例子（选填）"
    /></label>
  </section>
  <SoulPicker v-if="choice === 'templates'" :config="config" @close="choice = ''" />
  <Modal v-if="choice === 'savePrompt'" title="保存到 Soul 角色库" :exit="() => (choice = '')">
    <div class="stack" v-if="choice === 'savePrompt'">
      <label class="field"><span>Soul 名称</span><input v-model="promptName" maxlength="40" /></label>
      <label class="field"
        ><span>共享范围</span
        ><select v-model="promptScope">
          <option value="personal">仅自己</option>
          <option value="team">团队共享</option>
        </select></label
      >
      <pre class="preview-text">{{ config.prompt }}</pre>
    </div>
    <template #footer
      ><Btn
        class="primary"
        @click="savePrompt"
        :why="!promptName.trim() ? '请填写 Soul 名称' : ui.pending ? '正在保存，请稍等' : ''"
        >保存 Soul</Btn
      ></template
    >
  </Modal>
</template>
<style scoped>
.prompt-tools {
  margin-top: -8px;
  gap: 16px;
  justify-content: flex-end;
}
.prompt {
  line-height: 1.75;
  min-height: 140px;
}
</style>
