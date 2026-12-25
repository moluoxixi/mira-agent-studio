<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  NotebookPen,
  Plus,
  Search,
  ArrowUpRight,
  Copy,
  Trash2,
  History,
  LockKeyhole,
  UsersRound,
} from '@lucide/vue'
import { team, state } from '../../../composables/useSession'
import { admin } from '../../../permissions/access'
import { ui, intoClipboard } from '../../../composables/useUi'
import { operations } from './api'
import { act } from '../../../composables/useWorkspace'
import { dateTime } from '../../../utils/time'
import { go } from '../../../router/navigation'
import { last, emptyConfig } from '@mira/domain/types'
import type { Prompt } from '@mira/domain/web'
import Empty from '../../../components/Empty/index.vue'
import Modal from '../../../components/Modal/index.vue'
const q = ref(''),
  tab = ref('全部')
const results = computed(() =>
  (team.value.prompts || []).filter(
    (p) =>
      (tab.value === '全部' || (p.scope === 'personal' ? '仅自己' : '团队共享') === tab.value) &&
      (p.name + last(p.versions).body).toLowerCase().includes(q.value.trim().toLowerCase()),
  ),
)
const current = ref<Prompt>(),
  modal = ref(''),
  name = ref(''),
  body = ref(''),
  scope = ref<'team' | 'personal'>('personal'),
  v = ref(1)
const allowed = computed(() => !current.value || current.value.owner === state.value.me.id || admin.value)
function open(p?: Prompt) {
  current.value = p
  name.value = p?.name || ''
  body.value = p ? last(p.versions).body : ''
  scope.value = p?.scope || 'personal'
  v.value = p ? last(p.versions).v : 1
  modal.value = 'view'
}
function select(e: Event) {
  v.value = Number((e.target as HTMLSelectElement).value)
  body.value = current.value!.versions.find((x) => x.v === v.value)!.body
}
function create(title: string, content: string, source?: Prompt, version?: number) {
  ui.copy = { ...emptyConfig(team.value.defaultModel), name: title.slice(0, 36), prompt: content }
  if (
    source?.scope === 'team' &&
    version &&
    source.versions.some((r) => r.v === version && r.body === content)
  )
    ui.copy.soul = { id: source.id, v: version }
  go('edit/new')
}
const busy = computed(() => (ui.pending ? '正在保存，请稍等' : ''))
const why = computed(
  () =>
    busy.value ||
    (!name.value.trim() || !body.value.trim()
      ? '请填写名称和提示词'
      : current.value &&
          current.value.name === name.value &&
          last(current.value.versions).body === body.value &&
          scope.value === current.value.scope
        ? '修改名称、提示词或共享范围后可保存新版本'
        : ''),
)
async function save() {
  if (
    await act(
      {
        op: operations.save,
        id: current.value?.id,
        v: current.value?.versions.length,
        name: name.value,
        body: body.value,
        scope: scope.value,
      },
      '已保存角色提示词',
    )
  )
    modal.value = ''
}
async function remove() {
  if (
    await act(
      { op: operations.remove, id: current.value?.id, v: current.value?.versions.length },
      '已删除 Soul',
    )
  )
    modal.value = ''
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>Soul 角色库</h1>
      <p>管理角色提示词。Agent 选用一个版本，角色库后续更新不会改动已绑定的正文。</p>
    </div>
    <button class="primary" @click="open()"><Plus />新建 Soul</button>
  </header>
  <div class="tool-row flexible">
    <div class="tabs slim">
      <button v-for="t in ['全部', '团队共享', '仅自己']" :class="{ active: tab === t }" @click="tab = t">
        {{ t }}
      </button>
    </div>
    <label class="search"><Search /><input v-model="q" placeholder="搜索标题或正文" /></label>
  </div>
  <div class="web-grid" v-if="results.length">
    <div class="web-card stack" v-for="p in results" :key="p.id">
      <div class="row">
        <span class="icon-sq"><NotebookPen /></span>
        <div class="grow">
          <h3 class="ellipsis">{{ p.name }}</h3>
          <small>v{{ last(p.versions).v }} · {{ last(p.versions).by }}</small>
        </div>
        <span class="pill"
          ><component :is="p.scope === 'personal' ? LockKeyhole : UsersRound" />{{
            p.scope === 'team' ? '团队' : '个人'
          }}</span
        >
      </div>
      <p class="clamp-three">{{ last(p.versions).body }}</p>
      <div class="row bottom wrap">
        <button class="text-btn" @click="open(p)"><History />查看版本</button>
        <Btn class="ico" tip="复制提示词" @click="intoClipboard(last(p.versions).body)"><Copy /></Btn>
        <button
          class="secondary sm push"
          @click="create(p.name, last(p.versions).body, p, last(p.versions).v)"
        >
          创建 Agent<ArrowUpRight />
        </button>
      </div>
    </div>
  </div>
  <Empty
    v-else
    :title="q ? '没有匹配的提示词' : '从一份角色说明开始'"
    detail="模板会复制到 Agent 的草稿，更新模板不会改动正在使用的 Agent。"
    ><button class="secondary" @click="open()"><Plus />新建 Soul</button></Empty
  >
  <Modal
    v-if="modal"
    :exit="() => (modal = '')"
    :width="590"
    :title="modal === 'remove' ? '删除 Soul' : current ? 'Soul 与版本' : '新建 Soul'"
  >
    <p v-if="modal === 'remove'">
      删除「{{ current?.name }}」和它的全部历史版本。已经复制到 Agent 的提示词不受影响。
    </p>
    <div class="stack" v-else>
      <div class="row" v-if="current">
        <select class="auto" aria-label="切换版本" :value="v" @change="select">
          <option v-for="r of [...current.versions].reverse()" :value="r.v">
            v{{ r.v }} · {{ dateTime(r.at) }} · {{ r.by }}
          </option>
        </select>
        <Btn v-if="allowed" class="ico push danger-text" tip="删除 Soul" @click="modal = 'remove'"
          ><Trash2
        /></Btn>
      </div>
      <label class="field"
        ><span>Soul 名称</span
        ><input maxlength="40" v-model="name" :readonly="!allowed" placeholder="例如，门店交接审核员"
      /></label>
      <label class="field"
        ><span
          >角色提示词<b>{{ body.length }} / 6000</b></span
        ><textarea
          maxlength="6000"
          rows="10"
          v-model="body"
          :readonly="!allowed"
          placeholder="你负责什么？回答要遵循哪些步骤？缺少信息时如何处理？"
        />
      </label>
      <label class="field" v-if="allowed && current?.scope !== 'team'"
        ><span>共享范围</span
        ><select v-model="scope">
          <option value="personal">仅自己</option>
          <option value="team">团队编辑者可见</option>
        </select></label
      >
      <p v-if="current?.scope === 'personal' && scope === 'team'" class="info warn">
        共享会让团队编辑者看到全部历史版本，请先检查是否包含私人信息。
      </p>
      <p v-else class="hint">使用模板会将文字复制到草稿中。团队编辑者可以查看和修改该草稿。</p>
    </div>
    <template #footer>
      <button class="secondary" @click="modal = modal === 'remove' ? 'view' : ''">
        {{ modal === 'remove' ? '返回' : '关闭' }}
      </button>
      <Btn v-if="modal === 'remove'" class="primary" :why="busy" @click="remove">确认删除</Btn>
      <template v-else>
        <Btn
          v-if="current"
          class="secondary"
          :why="!body.trim() ? '填写提示词后可以创建' : ''"
          @click="create(name, body, current, v)"
          >创建 Agent</Btn
        >
        <Btn v-if="allowed" :why="why" class="primary" @click="save">{{
          current ? '保存新版本' : '保存 Soul'
        }}</Btn>
      </template>
    </template>
  </Modal>
</template>
