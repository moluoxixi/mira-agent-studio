<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import { Users, Network } from '@lucide/vue'
import type { Service } from '@mira/contracts/mcp'
import { providerProfile } from '@mira/domain/knowledge'
import { requestKnowledge } from '../../api'
import { act } from '../../../../../composables/useWorkspace'
import { team } from '../../../../../composables/useSession'
import { attempt, ui } from '../../../../../composables/useUi'
import Modal from '../../../../../components/Modal/index.vue'
import { useLatest } from '../../../../../composables/useLatest'
type Refs = { agents: { id: string; name: string }[]; employees: string[] }
type Row = Refs & {
  team: string
  name: string
  members: { name: string; id: string; digital?: boolean }[]
  assigned: string[]
  level?: 'read' | 'search'
  docs?: string[]
}
type Result = Refs & { teams: Row[] }
const props = defineProps<{ library: Service }>()
const result = ref<Result>(),
  selected = ref(''),
  dialog = ref(false),
  confirmed = ref(false)
const draft = ref<Row[]>([])
const current = computed(() => draft.value.find((g) => g.team === selected.value))
const request = useLatest(() =>
  [team.value.id, props.library.id, props.library.at, props.library.policy?.revision].join('/'),
)
const remote = computed(() => providerProfile(props.library).access === 'whole')
const affected = computed(() => draft.value.filter((g) => g.assigned.length))
const assigned = computed(() => result.value?.teams.filter((g) => g.assigned.length) || [])
const references = computed(() =>
  result.value
    ? [{ ...result.value, name: team.value.name, team: team.value.id }, ...result.value.teams].filter(
        (r) => r.agents.length || r.employees.length,
      )
    : [],
)
async function load() {
  const active = request.begin()
  const data = await attempt(() =>
    requestKnowledge<Result>({ team: team.value.id, id: props.library.id, op: 'audience' }),
  )
  if (active() && data) result.value = data
}
onMounted(load)
function edit() {
  draft.value = JSON.parse(JSON.stringify(result.value?.teams || []))
  for (const d of draft.value) d.level ||= 'search'
  selected.value = (affected.value[0] || draft.value[0])?.team || ''
  confirmed.value = false
  dialog.value = true
}
async function save() {
  const shares = affected.value.map((g) => ({
    team: g.team,
    members: g.assigned,
    level: g.level,
    docs: g.docs,
  }))
  if (
    await act(
      {
        op: 'kb.shares',
        id: props.library.id,
        at: props.library.at,
        revision: props.library.policy?.revision,
        shares,
        wholeConfirmed: confirmed.value,
      },
      '跨团队授权已更新',
    )
  ) {
    dialog.value = false
    await load()
  }
}
const missing = computed(() =>
  ui.pending
    ? '正在保存，请稍候'
    : affected.value.some((g) => g.docs?.length === 0)
      ? '请为每个授权团队至少选择一份文档'
      : remote.value && affected.value.length && !confirmed.value
        ? '请确认整库访问范围'
        : '',
)
</script>
<template>
  <div class="web-card stack">
    <div class="row wrap">
      <h3 class="grow">其他团队</h3>
      <Btn
        class="secondary sm"
        :why="
          !result
            ? '正在获取使用范围，请稍候'
            : !result.teams.length
              ? '目前没有其他可授权的团队，创建团队后可用'
              : ''
        "
        @click="edit"
        ><Users />分配权限</Btn
      >
    </div>
    <p v-if="!assigned.length" class="hint">未向其他团队开放。跨团队授权逐人指定，不会复制文档。</p>
    <div v-for="g in assigned" :key="g.team" class="row wrap">
      <strong>{{ g.name }}</strong> <span>{{ g.assigned.length }} 人或岗位</span
      ><small
        >{{ g.level === 'read' ? '原文及检索' : '检索片段' }} ·
        {{ g.docs ? g.docs.length + ' 份文档' : '整库' }}</small
      >
    </div>
    <div class="row">
      <Network :size="16" />
      <h3>被引用情况</h3>
    </div>
    <p class="hint" v-if="!references.length">暂无关联的 Agent 或数字员工。</p>
    <div class="stack small" v-for="r in references" :key="r.team">
      <strong>{{ r.name }}</strong>
      <p class="hint" v-if="r.agents.length">Agent · {{ r.agents.map((a) => a.name).join('、') }}</p>
      <p class="hint" v-if="r.employees.length">数字员工 · {{ r.employees.join('、') }}</p>
    </div>
  </div>
  <Modal v-if="dialog" title="跨团队授权" :width="620" :exit="() => (dialog = false)">
    <div class="stack" v-if="current">
      <label class="field"
        ><span>接收团队</span
        ><select v-model="selected">
          <option v-for="g in draft" :key="g.team" :value="g.team">
            {{ g.name }} · 已选 {{ g.assigned.length }} 人
          </option>
        </select></label
      >
      <div>
        <h3>指定人员与岗位</h3>
        <p class="hint">未勾选的人不能检索。取消团队全部勾选并保存即撤回授权。</p>
      </div>
      <div class="people">
        <label class="row" v-for="m in current.members" :key="m.id"
          ><input type="checkbox" v-model="current.assigned" :value="m.id" />{{ m.name }}
          <small>{{ m.digital ? '岗位' : '成员' }} · {{ m.id.slice(-6) }}</small></label
        >
      </div>
      <template v-if="!remote">
        <label class="field"
          ><span>访问级别</span
          ><select v-model="current.level">
            <option value="search">仅检索片段</option>
            <option value="read">检索及查阅正文</option>
          </select></label
        >
        <label class="row"
          ><input
            type="checkbox"
            :checked="!!current.docs"
            @change="current.docs = current.docs ? undefined : []"
          />限定文档，未限定时包括今后新增的内容</label
        >
        <div v-if="current.docs" class="people">
          <label class="row" v-for="d in library.documents?.filter((d) => !d.archivedAt)" :key="d.id"
            ><input type="checkbox" v-model="current.docs" :value="d.id" />{{ d.name }}</label
          >
        </div>
      </template>
      <label v-else class="info warn"
        ><input
          type="checkbox"
          v-model="confirmed"
        />外部来源不能区分文件权限。我确认所选人员和岗位都可以检索整库，包括今后新增的内容。</label
      >
      <p class="hint">保存将更新 {{ affected.length }} 个团队的授权。新加入的成员不会自动获得权限。</p>
    </div>
    <template #footer
      ><button class="secondary" @click="dialog = false">取消</button
      ><Btn class="primary" :why="missing" @click="save">保存授权</Btn></template
    >
  </Modal>
</template>
<style scoped>
.people {
  display: grid;
  gap: 10px;
  grid-template-columns: repeat(auto-fit, minmax(min(205px, 100%), 1fr));
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 10px;
  max-height: 240px;
  overflow: auto;
}
.people label {
  font-size: 13px;
  cursor: pointer;
  overflow-wrap: anywhere;
}
</style>
