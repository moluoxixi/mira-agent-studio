<script setup lang="ts">
import { computed } from 'vue'
import SettingsLayout from '../../../components/SettingsLayout/index.vue'
import { ConnectionLink } from '../connections/ui'
import { go } from '../../../router/navigation'
import { admin } from '../../../permissions/access'
import { state, team } from '../../../composables/useSession'
import { refresh } from '../../../composables/useWorkspace'
import { ui, intoClipboard, toast } from '../../../composables/useUi'
import { useModelSelection } from './composables/useModelSelection'
import ModelCard from './components/ModelCard/index.vue'
import { saveModelSelection } from './client'

const providers = computed(() => state.value.providers)
const { preferred, enabled, previous, selection, prefer, enable, problem, changed, reset } =
  useModelSelection(team, providers)
const why = computed(() =>
  ui.pending ? '正在保存，请等待当前操作完成' : !admin.value ? '请联系团队管理员修改设置' : problem.value,
)
async function save() {
  if (why.value) return
  const saved = await saveModelSelection(selection.value, previous.value, async () => {
    await refresh()
    toast('模型设置已被其他管理员修改。请核对最新设置后再保存。', true)
  })
  if (saved) {
    toast('设置已保存')
    reset()
  }
}
</script>
<template>
  <SettingsLayout
    title="模型与连接"
    detail="为新建的 Agent 设置默认模型，管理可选模型"
    aside="模型接入说明"
    :team="team.id"
    @copy="intoClipboard(team.id)"
  >
    <template #actions
      ><div class="row wrap">
        <button class="secondary" @click="go('environments')">运行环境</button
        ><ConnectionLink v-if="admin" /></div
    ></template>
    <ModelCard
      v-for="p in providers"
      :key="p.id"
      :provider="p"
      :current="p.id === team.defaultModel"
      :editable="admin"
      :enabled="enabled.includes(p.id)"
      :preferred="preferred === p.id"
      @enable="enable(p.id, $event)"
      @prefer="prefer(p.id)"
    />
    <div v-if="admin" class="row wrap">
      <Btn class="primary" :why="why" @click="save">保存设置</Btn>
      <template v-if="changed || problem"
        ><small>{{ problem }}</small
        ><button class="text-btn" @click="reset">重新载入</button></template
      >
    </div>
    <template #aside>
      <p>本机模型无需 API Key。首次运行需要加载模型，空闲后会自动释放。</p>
      <p>
        在「连接管理」中登记 Open Responses、Chat Completions
        模型、MCP、知识库和协作助手。当前账号没有入口时，请联系部署管理员为团队分配资源。
      </p>
      <p class="info">远程模型会收到提示词、消息及选定的技能与资料。启用前请确认数据可以发送到该服务。</p>
    </template>
  </SettingsLayout>
</template>
