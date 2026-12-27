<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { Bot, Files, RotateCcw } from '@lucide/vue'
import type { AgentDraft, AgentPage, AgentVersion } from '@mira/contracts/agent-studio'
import { can } from '../../../../../utils/request/platform'
import { go } from '../../../../../router/navigation'
import { useOperation } from '../../../../../composables/useOperation'
import { archiveDraft, compareDrafts, fromVersion, listStudio, withdrawVersion } from '../../client'
import { fieldNames } from '../../studio'
import UpgradePanel from '../UpgradePanel/index.vue'
const props = defineProps<{ versions: boolean }>()
const { busy, run, error, success } = useOperation()
const page = ref<AgentPage>()
const index = ref(0)
const tokens: string[] = []
const compare = ref<AgentDraft>(),
  changes = ref('')
const confirm = ref('')
function select(item?: AgentDraft) {
  compare.value = item
  changes.value = ''
}
async function load(position: number) {
  const token = tokens[position - 1]
  confirm.value = ''
  changes.value = ''
  try {
    const data = await listStudio({
      kind: props.versions ? 'versions' : 'drafts',
      ...(token ? { pageToken: token } : {}),
    })
    tokens.length = position
    if (data.nextPageToken) tokens.push(data.nextPageToken)
    page.value = data
    index.value = position
  } catch (cause) {
    page.value = undefined
    tokens.length = 0
    select()
    throw cause
  }
}
function refresh() {
  select()
  return load(0)
}
onMounted(() => run(refresh))
function diff(item: AgentDraft) {
  const before = compare.value
  if (!before || before.agentId !== item.agentId || before.draftId === item.draftId) return
  return run(async () => {
    const fields = await compareDrafts(item.agentId, before.draftId, item.draftId)
    if (compare.value !== before) return
    changes.value = fields.length
      ? '配置差异涉及' + fields.map((name) => fieldNames[name] ?? name).join('、')
      : '两稿的配置相同。'
  })
}
function open(item: AgentVersion, action: 'start' | 'rollback') {
  return run(async () => {
    const key = await fromVersion(item, action)
    go('agents/edit/' + item.agentId + '/' + key)
  })
}
function remove(item: AgentDraft | AgentVersion) {
  return run(async () => {
    if ('draftId' in item) await archiveDraft(item)
    else await withdrawVersion(item)
    await refresh()
  }, '已更新')
}
</script>
<template>
  <div class="p-stack">
    <UpgradePanel v-if="versions" />
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <Btn v-if="error" class="secondary" :why="busy && '正在读取，请稍候'" @click="run(refresh)"
      >重新读取首页</Btn
    >
    <p v-if="success || changes" role="status">{{ changes || success }}</p>
    <nav
      v-if="page && (index || page.nextPageToken)"
      class="p-row"
      :aria-label="versions ? '发布版本分页' : '草稿分页'"
    >
      <Btn
        class="secondary"
        :why="busy ? '正在处理，请稍候' : !index && '已在首页，翻到后面才能返回上一页'"
        @click="run(() => load(index - 1))"
        >上一页</Btn
      >
      <span role="status">第 {{ index + 1 }} 页 · {{ page.items.length }} 条</span>
      <Btn
        class="secondary"
        :why="busy ? '正在处理，请稍候' : !page.nextPageToken && '已到末页，返回上一页后可继续翻页'"
        @click="run(() => load(index + 1))"
        >下一页</Btn
      >
    </nav>
    <template v-if="page?.kind === 'drafts'">
      <div v-if="compare" class="p-row">
        <span>对照稿 {{ compare.title }} · 稿号 {{ compare.draftId }}</span>
        <Btn class="secondary" @click="select()">取消对照</Btn>
      </div>
      <article v-for="item in page.items" :key="item.draftId" class="p-panel p-stack">
        <div class="p-between">
          <h2 class="p-row">
            <Bot />{{ item.title }} <span class="p-badge">修订 {{ item.revision }}</span>
          </h2>
          <small>{{ new Date(item.changedMs).toLocaleString('zh-CN') }}</small>
        </div>
        <p class="p-muted">
          稿号 {{ item.draftId }} · {{ item.sourceVersion ? '来源 v' + item.sourceVersion : '独立起稿' }}
        </p>
        <div class="p-row">
          <Btn
            v-if="can('agents.draft') && can('agents.save')"
            class="primary"
            @click="go('agents/edit/' + item.agentId + '/' + item.draftId)"
            >继续编辑</Btn
          >
          <template v-if="can('agents.diff') && can('agents.draft')">
            <Btn v-if="!compare" class="secondary" @click="select(item)"><Files />选作对照</Btn>
            <span v-else-if="compare.draftId === item.draftId" class="p-badge">已选作对照</span>
            <Btn
              v-else-if="compare.agentId === item.agentId"
              class="secondary"
              :why="busy && '正在处理，请稍候'"
              @click="diff(item)"
              >比较两稿</Btn
            >
          </template>
          <Btn v-if="can('agents.delete')" class="secondary" @click="confirm = item.draftId">归档</Btn>
        </div>
        <div v-if="confirm === item.draftId" class="p-row">
          <span>归档后此稿将从列表中移除，已发布版本仍然保留。</span>
          <Btn class="secondary" @click="confirm = ''">取消</Btn>
          <Btn class="secondary" :why="busy && '正在归档，请稍候'" @click="remove(item)">确认归档</Btn>
        </div>
      </article>
    </template>
    <template v-else-if="page?.kind === 'versions'">
      <p class="p-muted">基于旧版起稿或回滚会创建新草稿。重新发布和授权后才能投放。</p>
      <article v-for="item in page.items" :key="item.reviewId" class="p-panel p-stack">
        <div class="p-between">
          <h2>{{ item.title }} · v{{ item.version }}</h2>
          <span class="p-badge">{{ item.state === 'active' ? '已发布' : '已撤下' }}</span>
        </div>
        <p class="p-muted">
          助手编号 {{ item.agentId }} · {{ new Date(item.publishedMs).toLocaleString('zh-CN') }}
        </p>
        <div class="p-row">
          <Btn v-if="can('agents.start') && can('agents.save')" class="secondary" @click="open(item, 'start')"
            >从此版起稿</Btn
          >
          <Btn
            v-if="can('agents.rollback') && can('agents.save')"
            class="secondary"
            @click="open(item, 'rollback')"
            ><RotateCcw />创建回滚稿</Btn
          >
          <Btn
            v-if="can('grants.issue') && can('grants.list') && item.state === 'active'"
            class="primary"
            @click="go('agents/grants/' + item.agentId + '/' + item.version)"
            >发起授权</Btn
          >
          <Btn
            v-if="can('agents.withdraw') && item.state === 'active'"
            class="secondary"
            @click="confirm = item.reviewId"
            >撤下版本</Btn
          >
        </div>
        <div v-if="confirm === item.reviewId" class="p-row">
          <span>撤下后使用该版的授权将失效。</span>
          <Btn class="secondary" @click="confirm = ''">取消</Btn>
          <Btn class="secondary" :why="busy && '正在撤下，请稍候'" @click="remove(item)">确认撤下</Btn>
        </div>
      </article>
    </template>
    <p v-if="busy && !page" role="status">正在读取列表…</p>
    <p v-if="!busy && !error && !page?.items.length" class="p-panel p-muted">
      {{ versions ? '当前空间还没有发布记录。' : '还没有自己的草稿，可创建助手或从已发布版本起稿。' }}
    </p>
  </div>
</template>
