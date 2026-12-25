<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowLeft, Send, History, Save, Settings2, MessagesSquare } from '@lucide/vue'
import { inputCapacity } from '@mira/domain/agent-capacity'
import { boundResources } from '@mira/domain/knowledge'
import { formatVersion } from '@mira/domain/types'
import { active, go } from '../../../../../router/navigation'
import { team, state } from '../../../../../composables/useSession'
import { show, ui } from '../../../../../composables/useUi'
import { needsReview, skillBindingIssue, skillRelease } from '../../../../resources/skills/public'
import Modal from '../../../../../components/Modal/index.vue'
import Note from '../../../../../components/Note/index.vue'
import { environmentIssue, environmentsOf } from '@mira/domain/execution'
import { Chat } from '../../../chat/ui'
import ConfigDiff from '../../components/ConfigDiff/index.vue'
import { isRequired } from '@mira/domain/quality'
import { useAgentDraft } from './composables/useAgentDraft'
import AgentBasics from './components/AgentBasics/index.vue'
import PromptFields from './components/PromptFields/index.vue'
import CapabilityBindings from './components/CapabilityBindings/index.vue'
const section = ref('settings')
const { config, disabled, bindIssue, save, conflict, useLatest, saveCopy } = useAgentDraft()
const models = computed(() => state.value.providers.filter((p) => team.value.models.includes(p.id)))
const environments = computed(() => environmentsOf(team.value))
const profile = computed(() => environments.value.find((e) => e.id === (config.environment || 'standard')))
const request = computed(() => needsReview(config))
const capacity = computed(() => {
  const model = models.value.find((m) => m.id === config.model)
  const skills = config.skills.flatMap(
    (b) => team.value.skills.find((s) => s.id === b.id)?.versions.filter((v) => v.v === b.v) || [],
  )
  const caps = boundResources(config).flatMap(
    (b) =>
      team.value.services.find((s) => s.id === b.id)?.capabilities.filter((c) => b.caps.includes(c.id)) || [],
  )
  return model ? inputCapacity(config, model, skills, caps) : undefined
})
const environmentProblem = computed(() => {
  const e = profile.value
  if (!e) return ''
  const bindings = boundResources(config).flatMap((b) => {
    const service = team.value.services.find((s) => s.id === b.id)
    return service ? [{ service, caps: service.capabilities.filter((c) => b.caps.includes(c.id)) }] : []
  })
  return environmentIssue(
    e,
    models.value.find((m) => m.id === config.model),
    bindings,
    config.links?.some((l) => team.value.directory?.some((d) => d.id === l.id && d.external)),
  )
})
const audienceIssue = computed(() =>
  !profile.value?.enabled
    ? '请先选择已启用的运行环境'
    : (config.execution || 'answer') !== 'answer' &&
        !profile.value.allowExternal &&
        models.value.find((m) => m.id === config.model)?.provider !== 'local'
      ? '请改用本机模型，或选择允许外部连接的环境'
      : environmentProblem.value ||
        capacity.value?.issue ||
        skillRelease(config, active.value?.id, request.value).issue,
)
async function release() {
  const a = await save(false)
  if (a) show('publish', { id: a.id })
}
const requiredChecks = computed(() =>
  (active.value?.checks || []).filter((c) => isRequired(c, team.value.requireTests)),
)
const remainingChecks = computed(
  () =>
    requiredChecks.value.filter(
      (c) =>
        ui.dirty ||
        !state.value.runs.find(
          (r) =>
            r.agentId === active.value?.id &&
            r.v === null &&
            r.qualityVersion == null &&
            r.rev === active.value?.rev &&
            r.currentDraft &&
            r.currentCheck &&
            (r.checkRev === undefined || r.checkRev === (active.value?.checkRev || 0)) &&
            r.checkId === c.id,
        )?.passed,
    ).length,
)
async function openQualityChecks() {
  const a = await save(false)
  if (a) show('checks', { id: a.id })
}
</script>
<template>
  <div class="editor">
    <header class="edit-bar">
      <Btn class="secondary back" @click="go('agents')" tip="返回 Agent 中心"><ArrowLeft /></Btn>
      <div class="grow">
        <h2 class="ellipsis">{{ active?.draft.name || '创建 Agent' }}</h2>
        <small
          >{{ ui.dirty ? '有未保存的修改' : active ? '草稿已保存' : '新草稿'
          }}{{ active?.live ? ' · 在线 ' + formatVersion(active.live) : '' }}</small
        >
      </div>
      <Btn
        v-if="active"
        class="ghost history-btn"
        tip="版本记录"
        @click="show('history', { id: active.id })"
        :why="ui.dirty && '保存当前草稿后即可管理历史版本'"
        ><History /><span>版本记录</span></Btn
      >
      <Btn class="secondary" @click="save()" :why="disabled"><Save /><span>保存草稿</span></Btn>
      <Btn
        class="primary"
        :why="disabled || (!config.prompt.trim() ? '填写角色提示词后即可发布' : audienceIssue || '')"
        @click="release"
        ><Send />{{ request ? '提交审核' : '发布' }}</Btn
      >
    </header>
    <div class="edit-nav">
      <button :class="{ selected: section === 'settings' }" @click="section = 'settings'">
        <Settings2 :size="16" />配置</button
      ><button :class="{ selected: section === 'chat' }" @click="section = 'chat'">
        <MessagesSquare :size="16" />试跑
      </button>
    </div>
    <Note v-if="!ui.dialog && !ui.modalCount" inline />
    <div class="edit-panels" :class="{ testing: section === 'chat' }">
      <div class="config-side">
        <AgentBasics :config="config" :models="models" :environments="environments" :profile="profile" />
        <PromptFields :config="config" />
        <CapabilityBindings :config="config" :issue="audienceIssue || (ui.dirty ? bindIssue : '')" />
        <section class="stack small">
          <div class="row wrap">
            <h3>发布前检查</h3>
            <small>题集 v{{ active?.checkRev || 0 }} · 必过 {{ requiredChecks.length }} 题</small>
            <Btn
              class="text-btn push"
              :why="disabled || (!config.prompt.trim() && '填写角色提示词后即可管理题库')"
              @click="openQualityChecks"
            >
              {{ ui.dirty ? '保存草稿并管理题库' : '管理题库' }}
            </Btn>
          </div>
          <p v-if="capacity" :class="capacity.issue ? 'info warn' : 'hint'">
            {{
              capacity.issue ||
              '固定内容预估 ' +
                capacity.estimated +
                ' / ' +
                capacity.available +
                ' 词元，已为问题和回复预留空间。实际用量以运行时为准。'
            }}
          </p>
          <p v-if="remainingChecks" class="info warn">
            当前草稿还有 {{ remainingChecks }} 道必过题未通过。
            模型、提示词、题集或关键依赖变化后，请重新试跑。
          </p>
          <p v-else class="hint">
            {{
              requiredChecks.length
                ? '当前草稿的必过题均已通过。'
                : '可添加脱敏样例，逐行核对字段、缺项追问和模拟工具回执。'
            }}
          </p>
        </section>
      </div>
      <Chat :agent="active" :config="config" mode="draft" :dirty="ui.dirty" :before-run="() => save(false)" />
    </div>
  </div>
  <Modal v-if="conflict" title="团队草稿有变化" :width="590" :exit="() => (conflict = undefined)">
    <div class="stack">
      <p class="info warn">
        {{
          conflict.latest
            ? '这份 Agent 已在其他页面更新，两份修改都保留着。对比后可以另存为新草稿，或放弃本页修改。'
            : '原草稿已被移除。当前修改仍在本页，可另存为新草稿。'
        }}
      </p>
      <ConfigDiff
        :before="conflict.latest?.draft"
        :after="config"
        before-label="团队最新版"
        after-label="本页未保存"
      />
    </div>
    <template #footer>
      <button class="text-btn" @click="conflict = undefined">继续编辑</button>
      <Btn
        v-if="conflict.latest"
        class="secondary"
        :why="ui.pending ? '请等待当前操作完成' : ''"
        @click="useLatest"
        >载入最新版</Btn
      >
      <Btn
        class="primary"
        :why="ui.pending ? '请等待当前操作完成' : skillBindingIssue(config)"
        @click="saveCopy"
        >另存为新草稿</Btn
      >
    </template>
  </Modal>
</template>
<style scoped>
.editor {
  background: #f6f7fb;
  display: flex;
  flex-direction: column;
  height: 100dvh;
  min-width: 0;
}
.edit-bar {
  padding: 15px 26px;
  background: white;
  border-bottom: 1px solid var(--line);
  display: flex;
  gap: 12px;
  align-items: center;
}
.edit-bar h2 {
  font-size: 17px;
}
.edit-bar small {
  font-size: 12px;
}
.edit-bar .back {
  padding-inline: 10px;
  margin-right: 4px;
}
.edit-nav {
  display: none;
}
.edit-panels {
  flex: 1;
  display: flex;
  min-height: 0;
  width: 100%;
  max-width: 1570px;
  margin: auto;
  padding: 22px;
  gap: 21px;
}
.config-side,
.edit-panels > .chat {
  border: 1px solid var(--line);
  border-radius: 15px;
  background: white;
}
.config-side {
  overflow: auto;
  width: 49%;
  padding: 0 25px 14px;
}
.config-side > :deep(section) {
  padding: 22px 0;
  border-bottom: 1px solid var(--line);
}
.config-side > :deep(section:last-of-type) {
  border: 0;
}
@media (max-width: 800px) {
  .edit-bar {
    padding: 11px;
    gap: 6px;
  }
  .edit-bar :is(.primary, .secondary, .ghost) {
    padding: 0 8px;
    gap: 4px;
  }
  .edit-bar h2 {
    font-size: 15px;
  }
  .edit-bar small {
    font-size: 11px;
  }
  .edit-bar .history-btn span,
  .edit-bar .secondary svg:not(.lucide-arrow-left),
  .edit-bar .primary svg {
    display: none;
  }
  .edit-bar .back {
    margin-right: 0;
  }
  .edit-nav {
    display: flex;
    background: white;
    padding: 4px;
    gap: 6px;
    border-bottom: 1px solid var(--line);
  }
  .edit-nav button {
    flex: 1;
    padding: 8px;
    color: var(--soft);
  }
  .edit-nav .selected {
    border-radius: 8px;
    background: var(--lav);
    color: var(--purple);
  }
  .edit-panels {
    padding: 16px 10px 10px;
  }
  .config-side {
    width: 100%;
    padding: 0 16px;
  }
  .edit-panels:not(.testing) .chat,
  .testing .config-side {
    display: none;
  }
}
</style>
