<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import { Search, ArrowLeft, Network, Copy, Send, Plus, ArrowRight } from '@lucide/vue'
import { team, state } from '../../../composables/useSession'
import { admin } from '../../../permissions/access'
import { go, openChat } from '../../../router/navigation'
import { requestCards } from './api'
import { attempt, ui, intoClipboard, toast } from '../../../composables/useUi'
import { refresh } from '../../../composables/useWorkspace'
import { download } from '../../../utils/files/download'
import { sendA2A } from './public'
import { online } from '../agent/public'
import { emptyConfig, liveOf } from '@mira/domain/types'
import Empty from '../../../components/Empty/index.vue'
import Avatar from '../../../components/Avatar/index.vue'
import Modal from '../../../components/Modal/index.vue'
type AgentEntry = {
  id: string
  icon: number
  card: {
    name: string
    description: string
    version: string
    skills: { examples?: string[] }[]
    supportedInterfaces: { url: string }[]
  }
}
const rows = ref<AgentEntry[]>([]),
  q = ref(''),
  view = ref<AgentEntry>(),
  prompt = ref(''),
  ready = ref(false)
const filtered = computed(() =>
  rows.value.filter((e) =>
    (e.card.name + e.card.description).toLowerCase().includes(q.value.trim().toLowerCase()),
  ),
)
const external = computed(() =>
  team.value.directory?.filter((e) =>
    (e.name + e.description).toLowerCase().includes(q.value.trim().toLowerCase()),
  ),
)
watch(
  team,
  async (space) => {
    const entries = await attempt(() => requestCards<AgentEntry[]>({ team: space.id }))
    if (space !== team.value) return
    rows.value = entries || []
    ready.value = true
  },
  { immediate: true },
)
function show(item: AgentEntry) {
  view.value = item
  prompt.value = ''
}
function draft(id: string, version: number) {
  ui.copy = {
    ...emptyConfig(team.value.defaultModel),
    name: '协作助手',
    prompt: '你负责汇总协作助手的意见，说明依据并列出可以执行的下一步。',
    links: [{ id, v: version, brief: '请根据你的职责检查问题并给出建议。' }],
  }
  go('edit/new')
}
function withAgent(e: AgentEntry) {
  const agent = online.value.find((a) => a.id === e.id)
  const release = agent && liveOf(agent)
  if (!release || release.v + '.0.0' !== e.card.version) {
    toast('协作者的版本或使用范围有变化，请在目录更新后重新选择', true)
    void attempt(() => refresh())
    return
  }
  draft(e.id, release.v)
}
async function invoke() {
  if (!view.value) return
  const id = view.value.id
  const result = await attempt(() => sendA2A(team.value.id, id, prompt.value))
  if (result) openChat(id, result.session)
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>协作目录</h1>
      <p>发现有权调用的 Agent，查看 A2A 名片并委派任务。</p>
    </div>
    <button class="secondary" @click="go('agents')"><ArrowLeft />Agent 中心</button>
  </header>
  <div class="stack">
    <div class="row wrap">
      <h2 class="grow">团队助手</h2>
      <label class="search"><Search /><input placeholder="搜索协作者" v-model="q" /></label>
    </div>
    <div v-if="filtered.length" class="web-grid">
      <div class="web-card stack" v-for="e in filtered" :key="e.id">
        <div class="row">
          <Avatar :size="43" :icon="e.icon" />
          <div class="grow">
            <h3 class="ellipsis">{{ e.card.name }}</h3>
            <small>v{{ e.card.version }}</small>
          </div>
          <span class="pill accent">A2A 1.0</span>
        </div>
        <p class="clamp-two">{{ e.card.description }}</p>
        <div class="row bottom wrap">
          <button class="text-btn" @click="show(e)">名片与委派<ArrowRight /></button
          ><button class="secondary sm push" v-if="state.role !== 'member'" @click="withAgent(e)">
            <Plus />创建协作助手
          </button>
        </div>
      </div>
    </div>
    <Empty v-else-if="ready" title="暂无可用协作者" detail="已发布且你可以使用的 Agent 会自动出现在这里。" />
    <div class="row wrap" v-if="state.role !== 'member'">
      <h2 class="grow">外部助手</h2>
      <button v-if="admin && state.me.operator" class="text-btn" @click="go('connections')">
        管理外部连接<ArrowRight />
      </button>
    </div>
    <div class="web-grid" v-if="external?.length">
      <div class="web-card stack" v-for="e in external">
        <div class="row">
          <span class="icon-sq"><Network /></span>
          <h3 class="grow">{{ e.name }}</h3>
          <span class="pill">外部</span>
        </div>
        <p>{{ e.description || '已登记的远程服务' }}</p>
        <button class="secondary sm bottom" @click="draft(e.id, e.v)">创建协作助手</button>
      </div>
    </div>
    <p v-else-if="state.role !== 'member'" class="role-note">
      外部 Agent 需由部署管理员登记 A2A
      地址和访问方式。绑定后只会转交分工说明与本轮问题，请确认对端可接收这些内容。
    </p>
  </div>
  <Modal v-if="view" :title="view.card.name" :exit="() => (view = undefined)" :width="600">
    <div class="stack">
      <p>{{ view.card.description }}</p>
      <div class="row">
        <span class="pill">A2A 1.0 · JSONRPC · 支持流式订阅</span
        ><button
          class="text-btn push"
          @click="intoClipboard(view.card.supportedInterfaces[0].url + '/.well-known/agent-card.json')"
        >
          <Copy />复制发现地址
        </button>
      </div>
      <details>
        <summary>查看 Agent Card</summary>
        <pre class="preview-text">{{ JSON.stringify(view.card, null, 2) }}</pre>
      </details>
      <p class="hint">网页委派沿用当前登录身份。每次委派都会生成独立任务，申请和执行进度可在任务中心查看。</p>
      <label class="field"
        ><span>委派任务</span
        ><textarea
          rows="4"
          maxlength="5000"
          v-model="prompt"
          :placeholder="view.card.skills[0]?.examples?.[0] || '告诉协作者需要完成的工作'"
        />
      </label>
    </div>
    <template #footer>
      <button
        class="secondary"
        @click="
          download(view.card.name + '-card.json', JSON.stringify(view.card, null, 2), 'application/json')
        "
      >
        下载名片
      </button>
      <Btn
        class="primary"
        :why="!prompt.trim() ? '请先填写任务内容' : ui.pending ? '正在提交，请稍后' : ''"
        @click="invoke"
        ><Send />发起委派</Btn
      >
    </template>
  </Modal>
</template>
