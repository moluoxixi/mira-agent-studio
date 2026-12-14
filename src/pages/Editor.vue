<script setup lang="ts">
import { computed, reactive, ref, onBeforeUnmount, watch, watchEffect } from 'vue'
import {
  ArrowLeft,
  Send,
  Plus,
  Boxes,
  Cable,
  History,
  X,
  Save,
  Settings2,
  MessagesSquare,
  PenLine,
  Cpu,
  Network,
  NotebookPen,
} from '@lucide/vue'
import {
  emptyConfig,
  liveOf,
  last,
  same,
  formatVersion,
  skillVersion,
  type Agent,
  type AgentConfig,
  type Service,
  type State,
  isEditor,
} from '../../shared/types'
import {
  current,
  active,
  team,
  state,
  go,
  show,
  clone,
  act,
  ui,
  toast,
  api,
  refresh,
  attempt,
} from '../studio'
import {
  canBind,
  canSkill,
  needsReview,
  postOnly,
  scopeLabel,
  skillBindingIssue,
  skillRelease,
  skillTargets,
} from '../skillAccess'
import Avatar from '../components/Avatar.vue'
import Modal from '../components/Modal.vue'
import { environmentsOf, modeNames, harnessNames } from '../../shared/execution'
import { online } from '../web'
import type { AgentDirectory } from '../../shared/web'
import Chat from '../components/Chat.vue'
import ConfigDiff from '../components/ConfigDiff.vue'
import QualityButton from '../components/QualityButton.vue'
import { isRequired } from '../../shared/quality'
import { starters } from '../../shared/starters'
const config = reactive<AgentConfig>(
  clone(active.value?.draft || ui.copy || emptyConfig(team.value.defaultModel)),
)
const original = ref(clone(active.value?.draft || emptyConfig(team.value.defaultModel)))
ui.copy = null
const section = ref('settings'),
  choice = ref(''),
  saving = ref(false)
const models = computed(() => state.value.providers.filter((p) => team.value.models.includes(p.id)))
const mode = computed({
  get: () => config.execution || 'answer',
  set: (v) => {
    config.execution = v
  },
})
const environments = computed(() => environmentsOf(team.value))
const envId = computed({
  get: () => config.environment || 'standard',
  set: (v) => {
    config.environment = v
  },
})
const profile = computed(() => environments.value.find((e) => e.id === envId.value))
const modeHelp = {
  answer: '先读取已绑定的资料和协作结果，再回答问题。适合日常咨询。',
  auto: '根据问题按需选择授权的资料、技能和协作者。需要时可等待补充或发起审批。',
  flow: '按所列顺序完成全部协作复核和资料读取，再办理其余步骤。可要求另一人确认协作意见，驳回后停止。',
}
const skills = computed(() =>
  config.skills.map((link) => ({ link, s: team.value.skills.find((s) => s.id === link.id) })),
)
const availableSkills = computed(() =>
  team.value.skills
    .filter((s) => canBind(s, active.value?.id))
    .map((s) => {
      const bound = config.skills.find((link) => link.id === s.id)
      return { s, bound, v: bound?.v ?? last(s.versions).v }
    }),
)
const request = computed(() => needsReview(config))
const bindIssue = computed(() => skillBindingIssue(config, active.value?.id))
const services = computed(() =>
  config.services.map((link) => ({ link, s: team.value.services.find((s) => s.id === link.id) })),
)
const audienceIssue = computed(() =>
  !profile.value?.enabled
    ? '请先选择已启用的运行环境'
    : mode.value !== 'answer' &&
        !profile.value.allowExternal &&
        models.value.find((m) => m.id === config.model)?.provider !== 'local'
      ? '请改用本机模型，或选择允许外部连接的环境'
      : skillRelease(config, active.value?.id, request.value).issue,
)
const disabled = computed(() =>
  !config.name.trim()
    ? '请填写 Agent 名称后保存'
    : saving.value
      ? '正在保存，请稍候'
      : ui.dirty
        ? bindIssue.value
        : '',
)
const rev = ref(active.value?.rev)
const conflict = ref<{ latest?: Agent }>()
function replaceConfig(draft: AgentConfig) {
  for (const key of ['links', 'execution', 'environment', 'approve'] as const)
    if (!(key in draft)) delete config[key]
  Object.assign(config, clone(draft))
  original.value = clone(draft)
}
watchEffect(() => {
  ui.dirty = !same(config, original.value)
})
onBeforeUnmount(() => {
  ui.dirty = false
})
watch(
  () => active.value?.rev,
  (n) => {
    if (!n || n === rev.value || !active.value || ui.dirty || saving.value) return
    replaceConfig(active.value.draft)
    rev.value = n
  },
)
async function compareLatest() {
  const snapshot = await api<State>('state', { team: team.value.id })
  if (!isEditor(snapshot.role)) throw Error('编辑权限已改变，请联系团队管理员')
  const latest = snapshot.team.agents.find((a) => a.id === active.value?.id)
  if (latest && latest.rev === rev.value) throw Error('绑定的模型或资源已变化，请核对后重新选择')
  conflict.value = { latest }
}
async function useLatest() {
  if (!confirm('放弃当前页面还没有保存的修改，载入团队中的草稿？')) return
  await attempt(async () => {
    await refresh()
    if (!active.value) go('agents', true)
    else ui.editorKey++
  })
}
async function saveCopy() {
  const id = await act(
    { op: 'agent.save', config: { ...clone(config), name: config.name.trim().slice(0, 32) + ' 副本' } },
    '已另存为新草稿，原 Agent 未变更',
  )
  if (!id) return
  ui.editorKey++
  go('edit/' + id, true)
}
function toggleSkill(id: string, v: number) {
  const index = config.skills.findIndex((s) => s.id === id)
  if (index !== -1) config.skills.splice(index, 1)
  else config.skills.push({ id, v })
}
function toggleMcp(service: Service, cap: string) {
  const link = config.services.find((s) => s.id === service.id)
  if (!link) config.services.push({ id: service.id, caps: [cap] })
  else {
    const index = link.caps.indexOf(cap)
    if (index === -1) link.caps.push(cap)
    else link.caps.splice(index, 1)
    if (!link.caps.length) config.services.splice(config.services.indexOf(link), 1)
  }
}
function removeService(id: string) {
  config.services = config.services.filter((s) => s.id !== id)
}
async function save(notify = true): Promise<Agent | undefined> {
  if (disabled.value) {
    toast(disabled.value, true)
    return
  }
  if (!ui.dirty && active.value) {
    if (notify) toast('已保存最新草稿')
    return active.value
  }
  saving.value = true
  try {
    const snapshot = clone(config)
    const id = await act(
      { op: 'agent.save', id: active.value?.id, rev: rev.value, config: snapshot },
      notify ? '草稿已保存' : '',
      active.value ? compareLatest : undefined,
    )
    if (!id) return
    const agent = team.value.agents.find((a) => a.id === id)
    if (!agent) return
    if (!active.value) {
      const path = 'edit/' + id + '/' + team.value.id
      history.replaceState(null, '', '#' + path)
      current.value = path
    }
    if (same(snapshot, config)) replaceConfig(agent.draft)
    else original.value = clone(agent.draft)
    rev.value = agent.rev
    return agent
  } finally {
    saving.value = false
  }
}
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
function pick(s: string) {
  choice.value = s
}
function addSkill() {
  choice.value = ''
  show('skill', {
    agentId: active.value?.id,
    after: (id: string) => {
      const option = availableSkills.value.find(({ s }) => s.id === id)
      if (option && !option.bound) toggleSkill(id, option.v)
    },
  })
}
const peers = computed<AgentDirectory[]>(() => [
  ...online.value
    .filter((a) => a.id !== active.value?.id)
    .map((a) => {
      const r = liveOf(a)!
      return {
        id: a.id,
        name: r.config.name,
        description: r.config.description,
        external: false,
        v: r.v,
        icon: r.config.icon,
        skills: [],
      }
    }),
  ...(team.value.directory || []),
])
const peer = (id: string) => peers.value.find((p) => p.id === id)
const promptName = ref(''),
  promptScope = ref('personal')
function saveAsPrompt() {
  promptName.value = config.name || ''
  promptScope.value = 'personal'
  pick('savePrompt')
}
async function savePrompt() {
  if (
    await act(
      { op: 'prompt.save', name: promptName.value, body: config.prompt, scope: promptScope.value },
      '已保存到角色提示词',
    )
  )
    choice.value = ''
}
function insert(prompt: string, starter?: (typeof starters)[number]) {
  if (config.prompt.trim() && !confirm('使用这份模板覆盖当前草稿中的角色提示词？')) return
  config.prompt = prompt
  if (starter && !active.value) {
    if (!config.name.trim()) config.name = starter.name
    if (!config.description.trim()) config.description = starter.description
    if (!config.starter.trim()) config.starter = starter.starter
  }
  choice.value = ''
}
function togglePeer(item: AgentDirectory) {
  config.links ??= []
  const index = config.links.findIndex((l) => l.id === item.id)
  if (index >= 0) config.links.splice(index, 1)
  else {
    if (config.links.length >= 2) {
      toast('每个 Agent 最多选择两位协作者', true)
      return
    }
    config.links.push({
      id: item.id,
      v: item.v,
      brief: '根据你的职责处理当前问题，给出可以核实的结论和依据。',
    })
  }
}
function selectIcon(i: number) {
  config.icon = i - 1
  choice.value = ''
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
    <div class="edit-panels" :class="{ testing: section === 'chat' }">
      <div class="config-side">
        <section class="stack">
          <h3>基本信息</h3>
          <div class="row name-line">
            <button class="avatar-picker" title="选择头像" aria-label="选择头像" @click="pick('avatar')">
              <Avatar :icon="config.icon" :size="62" /><span><PenLine :size="11" /></span>
            </button>
            <label class="field grow"
              ><span
                >Agent 名称<i class="req">*</i><b>{{ config.name.length }} / 36</b></span
              ><input maxlength="36" v-model="config.name" placeholder="例如，门店交接助手"
            /></label>
          </div>
          <label class="field"
            ><span>描述</span
            ><input v-model="config.description" maxlength="180" placeholder="用一句话说明它能做什么"
          /></label>
          <label class="field"
            ><span>模型</span>
            <div class="model-pick">
              <Cpu :size="17" /><select v-model="config.model">
                <option v-for="m in models" :value="m.id">
                  {{ m.name }} · {{ m.provider === 'local' ? '本地' : '远程'
                  }}{{ m.ready ? '' : '（未就绪）' }}
                </option>
              </select>
            </div></label
          >
          <div class="execution">
            <div class="row wrap"><strong>执行模式</strong><small>决定如何使用下方的能力</small></div>
            <div class="options" role="group" aria-label="执行模式">
              <button
                type="button"
                v-for="(label, id) in modeNames"
                :key="id"
                :aria-pressed="mode === id"
                @click="mode = id"
              >
                {{ label }}
              </button>
            </div>
            <p>{{ modeHelp[mode] }}</p>
            <label class="field"
              ><span>运行环境</span>
              <select v-model="envId">
                <option v-for="env in environments" :value="env.id" :key="env.id">
                  {{ env.name }} · {{ harnessNames[env.engine] }}{{ env.id === 'standard' ? '（默认）' : ''
                  }}{{ env.enabled ? '' : '（已停用）' }}
                </option>
              </select>
            </label>
            <p v-if="!profile?.enabled" class="danger-text">请联系管理员启用环境，或选择其他可用环境。</p>
            <p v-else-if="mode !== 'answer'">
              最多 {{ profile.steps }} 轮 ·
              {{ profile.allowTools ? '可申请 MCP 操作' : '不自动调用 MCP 操作' }} ·
              {{ profile.allowExternal ? '允许登记的外部连接' : '仅使用本地能力' }}
            </p>
            <label class="row" v-if="!team.approveTasks"
              ><input type="checkbox" v-model="config.approve" />正式运行前需要另一人审批</label
            >
            <p v-else>团队已要求所有正式运行先审批。</p>
          </div>
        </section>
        <section class="stack">
          <label class="field"
            ><span
              >角色提示词<i class="req">*</i><b>{{ config.prompt.length }} / 6000</b></span
            >
            <textarea
              class="prompt"
              rows="6"
              v-model="config.prompt"
              maxlength="6000"
              placeholder="你是谁？你要完成什么任务？请说明回答方式、边界和需要遵守的规则。"
            />
          </label>
          <div class="row wrap prompt-tools">
            <button class="text-btn" @click="pick('templates')"><NotebookPen />从模板选择</button>
            <Btn
              class="text-btn"
              :why="!config.prompt.trim() ? '填写角色提示词后可保存模板' : ''"
              @click="saveAsPrompt"
              >存为模板</Btn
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
        <section class="stack small">
          <div class="row wrap">
            <h3>发布前检查</h3>
            <small>题集 v{{ active?.checkRev || 0 }} · 必过 {{ requiredChecks.length }} 题</small>
            <QualityButton
              class="text-btn push"
              :why="disabled || (!config.prompt.trim() && '填写角色提示词后即可管理题库')"
              @click="openQualityChecks"
            >
              {{ ui.dirty ? '保存草稿并管理题库' : '管理题库' }}
            </QualityButton>
          </div>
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
        <section class="stack small">
          <div class="row">
            <Boxes class="purple" :size="19" />
            <h3>Skills</h3>
            <small>选填</small><button class="text-btn push" @click="pick('skills')"><Plus />添加技能</button>
          </div>
          <p class="muted" v-if="!skills.length">复用团队的工作方法、写作规范和任务模板。</p>
          <div v-for="{ link, s } in skills" :key="link.id" class="bound row">
            <div class="grow">
              {{ s?.name || '无权访问' }} <small v-if="!s?.enabled" class="danger-text">不可用</small>
              <p class="hint" v-if="s?.scope === 'restricted'">{{ skillTargets(s) }}</p>
              <p class="hint" v-if="s && canSkill(s, 'read')">{{ skillVersion(s, link.v)?.description }}</p>
              <p class="hint" v-if="s && !canSkill(s, 'bind')">无绑定权，无法切换版本或试跑</p>
            </div>
            <select
              :aria-label="'选择技能版本 ' + s.name"
              v-if="s && canBind(s, active?.id)"
              v-model.number="link.v"
            >
              <option v-for="v of s.versions" :value="v.v">
                v{{ v.v }}{{ last(s.versions) === v ? ' 最新' : '' }}
              </option>
            </select>
            <small v-else>v{{ link.v }}</small>
            <Btn class="ico" tip="移除技能" @click="toggleSkill(link.id, link.v)"><X /></Btn>
          </div>
          <p v-if="skills.some(({ s }) => s?.employeeIds?.length)" class="hint">{{ postOnly }}</p>
          <p v-if="audienceIssue || (ui.dirty && bindIssue)" class="info warn">
            {{ audienceIssue || bindIssue }}
          </p>
        </section>
        <section class="stack small">
          <div class="row">
            <Cable class="purple" :size="19" />
            <h3>MCP 服务</h3>
            <small>选填</small><button class="text-btn push" @click="pick('mcp')"><Plus />选择能力</button>
          </div>
          <p class="muted" v-if="!services.length">按需读取资料或调用外部操作。没有服务也能试跑。</p>
          <div class="bound row" v-for="{ link, s } in services" :key="link.id">
            <div class="grow">
              {{ s?.name || '服务已移除' }}
              <small v-if="!s?.enabled || link.caps.some((c) => !s?.allowed.includes(c))" class="danger-text"
                >授权不可用</small
              >
              <p class="hint">
                {{
                  s?.capabilities
                    .filter((c) => link.caps.includes(c.id))
                    .map((c) => c.name)
                    .join('、')
                }}
              </p>
            </div>
            <button class="text-btn" @click="pick('mcp')">配置</button
            ><Btn class="ico" tip="移除服务" @click="removeService(link.id)"><X /></Btn>
          </div>
        </section>
        <section class="stack small">
          <div class="row">
            <Network class="purple" :size="19" />
            <h3>协作 Agent</h3>
            <small>选填</small
            ><button class="text-btn push" @click="pick('peers')"><Plus />选择协作者</button>
          </div>
          <p class="muted" v-if="!config.links?.length">
            可让已发布的助手先处理子任务，再由当前 Agent 汇总。
          </p>
          <div class="bound stack small" v-for="(l, i) of config.links" :key="l.id">
            <div class="row">
              <Avatar :icon="peer(l.id)?.icon" :size="28" /><strong class="grow ellipsis">{{
                peer(l.id)?.name || '协作助手已不可用'
              }}</strong>
              <small v-if="peer(l.id)?.external">外部 A2A</small><small v-else>v{{ l.v }}</small>
              <button
                class="text-btn"
                v-if="peer(l.id) && peer(l.id)?.v !== l.v"
                @click="l.v = peer(l.id)!.v"
              >
                更新绑定
              </button>
              <Btn class="ico" tip="移除协作者" @click="config.links?.splice(i, 1)"><X /></Btn>
            </div>
            <label class="field"
              ><span>分工说明</span><textarea v-model="l.brief" maxlength="320" rows="2" />
            </label>
            <label v-if="mode === 'flow'" class="row">
              <input type="checkbox" v-model="l.review" />正式办理时，须另一人确认这份协作意见后继续
            </label>
          </div>
          <p v-if="config.links?.length" class="hint">
            {{
              mode === 'auto' ? '按需转交必要输入与分工。' : '按顺序转交本轮问题和分工说明。'
            }}协作者的知识库须同时绑定到当前 Agent。其自主申请的 MCP 操作也只能来自双方已绑定的交集。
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
  <Modal
    v-else-if="choice"
    :title="
      (
        {
          avatar: '选择头像',
          skills: '添加技能',
          templates: '选择角色模板',
          savePrompt: '将提示词保存为模板',
          peers: '选择协作 Agent',
        } as Record<string, string>
      )[choice] || '选择 MCP 能力'
    "
    :exit="() => (choice = '')"
  >
    <div v-if="choice === 'peers'" class="stack small">
      <p class="info">
        选择至多两个已发布的助手。{{
          mode === 'auto' ? '按需发送子任务内容' : '会发送本轮原始问题'
        }}，请确认接收方可以处理这些内容。
      </p>
      <label class="pick-item" v-for="p of peers" :class="{ on: config.links?.some((l) => l.id === p.id) }">
        <input type="checkbox" :checked="config.links?.some((l) => l.id === p.id)" @change="togglePeer(p)" />
        <Avatar :icon="p.icon" :size="32" />
        <div class="grow">
          <strong>{{ p.name }}</strong>
          <p class="hint">{{ p.description || '无说明' }}</p>
        </div>
        <small>{{ p.external ? '外部 A2A' : 'v' + p.v }}</small>
      </label>
      <p v-if="!peers.length" class="hint">
        暂时没有其他可用助手。可先发布团队 Agent，或在模型与连接中登记 A2A 服务。
      </p>
    </div>
    <div class="stack" v-if="choice === 'templates'">
      <p class="hint">选用后会将模板正文复制到当前团队草稿。其他编辑者可以查看这段文字。</p>
      <div class="stack small" v-for="p of team.prompts">
        <div class="row">
          <strong class="grow">{{ p.name }}</strong><small
            >{{ p.scope === 'team' ? '团队' : '个人' }} · v{{ p.versions.length }}</small
          ><button class="secondary sm" @click="insert(last(p.versions).body)">使用</button>
        </div>
        <pre class="preview-text">{{ last(p.versions).body }}</pre>
      </div>
      <div class="stack small">
        <h3>内置示例</h3>
        <p class="hint">
          只用提示词即可试跑。{{ active ? '仅替换角色提示词。' : '会自动填写空白的名称、描述和示例问题。' }}
        </p>
        <div class="stack small starter-option" v-for="item of starters" :key="item.name">
          <div class="row">
            <strong class="grow">{{ item.name }}</strong>
            <button class="secondary sm" @click="insert(item.prompt, item)">使用示例</button>
          </div>
          <p class="hint">{{ item.prompt }}</p>
          <p class="sample-query">试着问「{{ item.starter }}」</p>
        </div>
      </div>
    </div>
    <div class="stack" v-if="choice === 'savePrompt'">
      <label class="field"><span>模板名称</span><input v-model="promptName" maxlength="40" /></label>
      <label class="field"
        ><span>共享范围</span
        ><select v-model="promptScope">
          <option value="personal">仅自己</option>
          <option value="team">团队共享</option>
        </select></label
      >
      <pre class="preview-text">{{ config.prompt }}</pre>
    </div>
    <div class="avatar-grid" v-if="choice === 'avatar'">
      <button
        v-for="i in 12"
        :key="i"
        :aria-label="'头像 ' + i"
        @click="selectIcon(i)"
        :class="{ on: config.icon === i - 1 }"
      >
        <Avatar :icon="i - 1" :size="60" />
      </button>
    </div>
    <div class="stack small" v-if="choice === 'skills'">
      <p class="muted">仅列出你可为此 Agent 绑定的技能。新绑定使用最新版，之后需手动切换版本。</p>
      <p v-if="!active" class="hint">请先保存草稿，再添加指定此 Agent 的专属技能。</p>
      <p v-if="!availableSkills.length" class="info">暂无可选技能，可联系负责人授权或创建技能。</p>
      <template v-for="{ s, bound, v } in availableSkills" :key="s.id">
        <label class="pick-item" :class="{ on: bound }">
          <input type="checkbox" :checked="!!bound" @change="toggleSkill(s.id, v)" />
          <div class="grow">
            <strong>{{ s.name }}</strong>
            <p class="hint">{{ scopeLabel(s) }} · v{{ v }}</p>
            <p v-if="s.scope === 'restricted'" class="hint">{{ skillTargets(s) }}</p>
            <p v-if="canSkill(s, 'read')" class="hint">{{ skillVersion(s, v)?.description }}</p>
            <p v-else class="hint">已获绑定权，正文和附件不可见</p>
          </div>
        </label>
      </template>
      <button class="text-btn add-inline" @click="addSkill"><Plus />创建并添加 Skill</button>
    </div>
    <div v-if="choice === 'mcp'" class="stack">
      <p class="muted">
        {{ mode === 'auto' ? '助手会按需检索选中的资料。' : '每次提问都会读取选中的资料。' }}
        {{ mode === 'answer' ? '操作由使用者逐次选择。' : '仅在运行环境许可时才能申请操作。' }}
        外部 MCP 操作须由另一位有权限的成员核对参数并批准。
      </p>
      <p v-if="!team.services.some((s) => s.enabled && s.allowed.length)" class="info">
        还没有可用的 MCP 能力。请管理员在「MCP 服务」中接入并授权，或暂时留空。
      </p>
      <template v-for="s in team.services" :key="s.id"
        ><div v-if="s.enabled && s.allowed.length" class="stack small">
          <strong>{{ s.name }}</strong>
          <label
            class="pick-item"
            v-for="c in s.capabilities.filter((c) => s.allowed.includes(c.id))"
            :class="{ on: config.services.find((b) => b.id === s.id)?.caps.includes(c.id) }"
          >
            <input
              type="checkbox"
              :checked="config.services.find((b) => b.id === s.id)?.caps.includes(c.id)"
              @change="toggleMcp(s, c.id)"
            />
            <div class="grow">
              <strong>{{ c.name }}</strong>
              <p class="hint">{{ c.desc }}</p>
            </div>
            <span class="chip">{{ c.kind === 'tool' ? '操作' : '资料' }}</span>
          </label>
        </div></template
      >
    </div>
    <template v-if="choice !== 'avatar'" #footer
      ><Btn
        v-if="choice === 'savePrompt'"
        class="primary"
        @click="savePrompt"
        :why="!promptName.trim() ? '请填写模板名称' : ui.pending ? '正在保存，请稍等' : ''"
        >保存模板</Btn
      ><button v-else class="primary" @click="choice = ''">完成</button></template
    >
  </Modal>
</template>
<style scoped>
.execution {
  display: grid;
  gap: 10px;
  font-size: 13px;
}
.execution p {
  font-size: 12px;
  color: var(--soft);
  line-height: 1.7;
}
.options {
  display: flex;
  gap: 4px;
  padding: 4px;
  border-radius: 10px;
  background: #f4f5f9;
}
.options button {
  flex: 1;
  min-width: 0;
  height: 32px;
  font-size: 13px;
  border-radius: 7px;
  color: var(--soft);
}
.options button[aria-pressed='true'] {
  background: white;
  color: var(--purple);
  font-weight: 600;
  box-shadow: 0 1px 4px #1c215219;
}

.starter-option {
  border: 1px solid var(--line);
  padding: 14px 16px;
  border-radius: 13px;
}
.sample-query {
  font-size: 13px;
  background: var(--lav);
  color: #433778;
  padding: 10px 12px;
  border-radius: 9px;
  line-height: 1.7;
}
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
.config-side section {
  padding: 22px 0;
  border-bottom: 1px solid var(--line);
}
.config-side section:last-child {
  border: 0;
}
.name-line {
  gap: 16px;
  align-items: flex-end;
}
.avatar-picker {
  position: relative;
}
.avatar-picker span {
  background: white;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  position: absolute;
  bottom: -4px;
  right: -3px;
  color: var(--purple);
  box-shadow: 0 1px 5px #28255b26;
}
.model-pick {
  position: relative;
}
.model-pick > svg {
  position: absolute;
  left: 12px;
  top: 12px;
  color: var(--purple);
  pointer-events: none;
}
.model-pick select {
  padding-left: 37px;
}
.prompt-tools {
  margin-top: -8px;
  gap: 16px;
  justify-content: flex-end;
}
.prompt {
  line-height: 1.75;
  min-height: 140px;
}
.avatar-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 13px;
  place-items: center;
}
.avatar-grid button {
  border: 2px solid transparent;
  border-radius: 22px;
  padding: 3px;
}
.avatar-grid button:is(:hover, .on) {
  border-color: var(--purple);
}
.bound {
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 11px 12px;
  overflow-wrap: anywhere;
}
.bound select {
  width: auto;
  max-width: 100px;
  font-size: 12px;
  padding: 4px;
  height: 31px;
}
.add-inline {
  padding: 12px 0;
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
  .avatar-grid {
    gap: 6px;
  }
  .avatar-grid svg {
    width: 48px;
    height: 48px;
  }
}
</style>
