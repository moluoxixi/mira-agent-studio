<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Plus, RefreshCw } from '@lucide/vue'
import {
  exportKinds,
  type ExportKind,
  type ExportPolicyView,
  type ExportRule,
} from '../../shared/export-policy'
import { policyMinute } from '../../shared/policy-doc'
import { liveOf } from '../../shared/types'
import { admin, api, attempt, dateTime, now, refresh, state, team, toast } from '../studio'
import Modal from './Modal.vue'

const policy = ref<ExportPolicyView>()
const busy = ref(false)
const op = ref<'save' | 'revoke' | 'readOnly'>()
const target = ref<ExportRule>()
const person = ref('')
const agent = ref('')
const kinds = ref<ExportKind[]>([])
const until = ref('')
const reason = ref('')
const review = ref(false)
const people = computed(() => team.value.members.filter((m) => !m.digital))
const agents = computed(() =>
  team.value.agents.map((a) => ({ id: a.id, name: liveOf(a)?.config.name || a.draft.name })),
)
function labels(items: { id: string; name: string }[]) {
  const counts = new Map<string, number>()
  for (const item of items) counts.set(item.name, (counts.get(item.name) || 0) + 1)
  return new Map(items.map((i) => [i.id, counts.get(i.name) === 1 ? i.name : i.name + ' · ' + i.id]))
}
const memberNames = computed(() => labels(people.value))
const agentNames = computed(() => labels(agents.value))
const name = (id: string) => memberNames.value.get(id) || '已移除'
const assistant = (id: string) => agentNames.value.get(id) || '已移除'
const types = (selected: ExportKind[]) => selected.map((k) => exportKinds[k]).join('、')
const active = (r: ExportRule) => !r.invalid && r.until > now.value
const validCount = computed(() => policy.value?.rules.filter(active).length || 0)
const previous = computed(() =>
  policy.value?.rules.find((r) => r.person === person.value && r.agent === agent.value),
)
const lock = computed(() => (busy.value ? '正在处理导出权限，请等待本次请求完成' : ''))
const addWhy = computed(() => lock.value || (!agents.value.length ? '请先在团队中创建助手' : ''))
const why = computed(() => {
  if (lock.value) return lock.value
  if (op.value === 'save') {
    if (!people.value.some((m) => m.id === person.value)) return '请选择一位在岗成员'
    if (!agents.value.some((a) => a.id === agent.value)) return '请选择一个团队助手'
    if (!kinds.value.length) return '请至少选择一种允许导出的内容'
    const end = Date.parse(until.value)
    if (!(end > now.value && end <= now.value + 366 * 86400000)) return '请选择未来 366 天内的到期时间'
  }
  return reason.value.trim() ? '' : '请填写本次变更的原因'
})
const toggle = computed(() => (policy.value?.readOnly ? '解除团队只读' : '设为团队只读'))
const title = computed(() =>
  op.value === 'readOnly'
    ? toggle.value
    : op.value === 'revoke'
      ? '收回导出权限'
      : review.value
        ? '确认导出范围'
        : target.value
          ? '修改导出授权'
          : '添加导出授权',
)
function open(action: NonNullable<typeof op.value>, rule?: ExportRule) {
  if (busy.value) return
  op.value = action
  target.value = rule
  person.value = rule?.person || ''
  agent.value = rule?.agent || ''
  kinds.value = rule ? [...rule.kinds] : []
  until.value = policyMinute(rule && active(rule) ? rule.until : Date.now() + 30 * 86400000)
  reason.value = ''
  review.value = false
}
function close() {
  if (!busy.value) op.value = undefined
}
let sequence = 0
async function request(save = false) {
  if (!admin.value || busy.value || (save && (!op.value || !policy.value || why.value))) return
  if (save && op.value === 'save' && !review.value) {
    review.value = true
    return
  }
  const id = team.value.id,
    seq = ++sequence
  const change =
    op.value === 'save'
      ? {
          id: previous.value?.id,
          roster: policy.value?.roster,
          person: person.value,
          agent: agent.value,
          kinds: kinds.value,
          until: Date.parse(until.value),
        }
      : op.value === 'readOnly'
        ? { readOnly: !policy.value?.readOnly }
        : { id: target.value?.id }
  busy.value = true
  const data = await attempt(() =>
    api<ExportPolicyView>(
      'exportPolicy',
      save
        ? { team: id, op: op.value, rev: policy.value?.revision, reason: reason.value, ...change }
        : { team: id, op: 'list' },
    ),
  )
  if (seq !== sequence || team.value.id !== id || !admin.value) return
  busy.value = false
  if (!save || data) policy.value = data
  if (!save) return
  if (!data) {
    review.value = false
    const revision = policy.value?.revision,
      roster = policy.value?.roster
    await attempt(() => refresh(id))
    if (seq !== sequence || team.value.id !== id || !admin.value) return
    await request()
    if (!policy.value || revision !== policy.value.revision || roster !== policy.value.roster) close()
    return
  }
  close()
  toast('下载与复制权限已更新')
}
watch(
  () => [team.value.id, state.value.me.id, admin.value].join('/'),
  () => {
    ++sequence
    busy.value = false
    close()
    policy.value = undefined
    void request()
  },
  { immediate: true },
)
watch(
  () => state.value.stamp,
  () => {
    if (!op.value) void request()
  },
)
</script>

<template>
  <section v-if="admin" class="stack exports" aria-labelledby="exports-heading">
    <header class="row wrap">
      <div class="intro">
        <h3 id="exports-heading">下载与复制</h3>
        <p class="hint">仅限有正文查看权的成员。授权不会扩大可查看的记录或数字员工交付范围。</p>
      </div>
      <span :title="lock || undefined"
        ><Btn class="secondary sm" :why="lock" @click="request()"><RefreshCw />刷新权限</Btn></span
      >
    </header>
    <p v-if="!policy" class="info" role="status">
      {{ busy ? '正在读取权限…' : '读取失败，请刷新权限后重试' }}
    </p>
    <template v-else>
      <div class="row wrap mode" :class="{ paused: policy.readOnly }">
        <div class="intro">
          <b>{{ policy.readOnly ? '团队只读' : '本人普通对话可导出' }}</b>
          <p v-if="policy.readOnly">全员暂停下载与复制，包括管理员、已授权成员和本人上传的附件。</p>
          <p v-else>
            本人上传的附件可直接下载。业务工具、受控知识、专属或受控
            Skill、协作及数字员工交付的回答和文稿需要单独授权。
          </p>
        </div>
        <span :title="lock || undefined"
          ><Btn class="secondary" :why="lock" @click="open('readOnly')">{{ toggle }}</Btn></span
        >
      </div>
      <div class="row wrap">
        <h3 class="intro">单独授权</h3>
        <span :title="addWhy || undefined"
          ><Btn class="primary" :why="addWhy" @click="open('save')"><Plus />添加授权</Btn></span
        >
      </div>
      <p v-if="!policy.rules.length" class="info">还没有单独授权。请选择成员、助手、导出类型和期限。</p>
      <div v-else class="rules">
        <article v-for="r in policy.rules" :key="r.id" class="row wrap">
          <div class="intro">
            <b>{{ name(r.person) }} · {{ assistant(r.agent) }}</b>
            <p>{{ types(r.kinds) }} · 到期 {{ dateTime(r.until) }}</p>
            <small>{{ name(r.by) }} 于 {{ dateTime(r.at) }} 授权 · {{ r.reason }}</small>
          </div>
          <span>{{
            r.invalid ? '身份或助手已变更' : !active(r) ? '已到期' : policy.readOnly ? '已暂停' : '已授权'
          }}</span>
          <span v-if="!r.invalid" :title="lock || undefined"
            ><Btn class="text-btn" :why="lock" @click="open('save', r)">修改</Btn></span
          >
          <span :title="lock || undefined"
            ><Btn class="text-btn" :why="lock" @click="open('revoke', r)">收回</Btn></span
          >
        </article>
      </div>
    </template>
  </section>
  <Modal v-if="op && policy && admin" :title="title" :exit="close" :width="550">
    <div class="stack exports">
      <template v-if="op === 'save'">
        <div v-if="!target && !review" class="pair">
          <label class="field"
            ><span>团队成员</span>
            <select v-model="person">
              <option value="">请选择成员</option>
              <option v-for="m in people" :key="m.id" :value="m.id">{{ name(m.id) }}</option>
            </select>
          </label>
          <label class="field"
            ><span>助手</span>
            <select v-model="agent">
              <option value="">请选择助手</option>
              <option v-for="a in agents" :key="a.id" :value="a.id">{{ assistant(a.id) }}</option>
            </select>
          </label>
        </div>
        <h3 v-else>{{ name(person) }} · {{ assistant(agent) }}</h3>
        <p v-if="previous" class="info">
          {{ previous.invalid ? '原授权已失效，请按成员当前身份重新核对。' : '本次设置会替换原授权。' }}
          原范围为{{ types(previous.kinds) }}，到期时间为 {{ dateTime(previous.until) }}。
        </p>
        <template v-if="!review">
          <fieldset>
            <legend>允许导出</legend>
            <div class="row wrap">
              <label v-for="(label, kind) in exportKinds" :key="kind">
                <input type="checkbox" v-model="kinds" :value="kind" /> {{ label }}
              </label>
            </div>
          </fieldset>
          <label class="field"
            ><span>授权到期时间</span><input type="datetime-local" v-model="until"
          /></label>
        </template>
        <div v-else class="summary">
          <b>{{ types(kinds) }}</b>
          <p>有效至 {{ dateTime(Date.parse(until)) }}</p>
          <p>授权原因 · {{ reason }}</p>
        </div>
        <p class="hint">成员仍须能查看原内容。本人普通对话和原始上传附件沿用团队默认规则。</p>
        <p v-if="policy.readOnly" class="info warn">团队当前只读，解除只读后仍有效的授权才会生效。</p>
      </template>
      <template v-else-if="op === 'revoke' && target">
        <h3>{{ name(target.person) }} · {{ assistant(target.agent) }}</h3>
        <p>将收回{{ types(target.kinds) }}的单独授权。已导出的副本需要另行处理。</p>
      </template>
      <p v-else-if="policy.readOnly" class="info">
        本人普通对话和上传附件将恢复导出，仍有效的 {{ validCount }} 条单独授权也会恢复。
      </p>
      <p v-else class="info warn">
        团队所有人的下载与复制都将暂停，包括管理员和已授权成员。原有查看权限保持不变。
      </p>
      <label v-if="!review" class="field"
        ><span>变更原因</span>
        <input v-model="reason" maxlength="180" placeholder="简要填写用途或依据，请勿填写正文或凭据" />
      </label>
    </div>
    <template #footer>
      <span :title="lock || undefined"
        ><Btn class="secondary" :why="lock" @click="review ? (review = false) : close()">{{
          review ? '上一步' : '取消'
        }}</Btn></span
      >
      <span :title="why || undefined"
        ><Btn class="primary" :why="why" @click="request(true)">
          {{ op === 'save' ? (review ? '确认授权' : '核对范围') : op === 'revoke' ? '确认收回' : toggle }}
        </Btn></span
      >
    </template>
  </Modal>
</template>

<style scoped>
.exports {
  gap: 18px;
  overflow-wrap: anywhere;
}
.intro {
  flex: 1 1 250px;
  min-width: 0;
}
.exports h3 {
  margin: 0;
}
.intro p,
.summary p {
  margin-top: 4px;
}
.mode,
.rules {
  border: 1px solid var(--line);
  border-radius: 14px;
}
.mode,
.rules article {
  padding: 16px 18px;
  gap: 16px;
}
.mode {
  background: var(--muted);
}
.paused b {
  color: #a34c00;
}
.rules article + article {
  border-top: 1px solid var(--line);
}
.pair {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
fieldset {
  min-width: 0;
  border-radius: 12px;
  border: 1px solid var(--line);
  padding: 12px 16px;
}
legend {
  font-weight: 550;
  padding: 0 4px;
}
fieldset .row {
  gap: 12px 18px;
}
@media (max-width: 560px) {
  .pair {
    grid-template-columns: 1fr;
  }
  .mode,
  .rules article {
    padding: 14px;
    gap: 12px;
  }
  .intro {
    flex-basis: 100%;
  }
}
</style>
