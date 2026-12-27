<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Plus, RefreshCw } from '@lucide/vue'
import {
  isDeployment,
  isGrant,
  paymentReady,
  type AgentField,
  type AgentPath,
} from '@mira/contracts/platform'
import type { AgentVersion } from '@mira/contracts/agent-studio'
import { can, principal, requestId } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { current } from '../../../../../router/navigation'
import { grantImpact, listStudio, sharingList, updateSharing } from '../../client'
import {
  actions,
  fieldLabels,
  payerLabel,
  pilotBaseline,
  pilotMembers,
  purposes,
  sponsorshipAction,
  stages,
  untilIssue,
  type SharingAction,
  type SharingTab,
} from '../../sharing'
import GrantRequest from '../GrantRequest/index.vue'

const props = defineProps<{ tab: SharingTab }>()
const { busy, run, error, success } = useOperation()
const rows = ref<AgentPath[]>([]),
  versions = ref<AgentVersion[]>([])
const nextVersionPage = ref<string>()
const issuing = ref(false),
  query = ref('')
const canIssue = props.tab === 'grants' && can('grants.issue') && can('agents.list')
const visible = computed(() =>
  rows.value.filter((row) =>
    [row.title, row.target, row.agentId, row.basisId, row.sponsorSpace ?? ''].some((part) =>
      part.includes(query.value.trim()),
    ),
  ),
)
const selected = ref<AgentPath>()
const action = ref<SharingAction>()
const fields = ref<AgentField[]>([]),
  automatic = ref(false),
  members = ref(''),
  until = ref('')
const impact = ref<Awaited<ReturnType<typeof grantImpact>>>()
const base = computed(() =>
  isDeployment(selected.value) ? pilotBaseline(selected.value, rows.value.filter(isDeployment)) : undefined,
)
const date = (time: number) => new Date(time).toLocaleString('zh-CN')
const message = {
  approve: '请核对接收方、用途、付款方、期限和范围。使用其他空间代付时还需其负责人同意。',
  sponsor:
    '确认后，本空间承担这项授权产生的费用。同意人须独立于申请人、授权审核人和个人受益人。代付不会授予任务正文、附件或个人记忆的读取权限。',
  unsponsor:
    '终止后不能恢复这份代付，也不能再据此产生新费用。已发生的费用不会退款，独立获准的历史查阅不受影响。',
  restrict: '本次只收紧提供方的授权。接收方已去掉的能力不会恢复，新增范围需重新授权和审批。',
  revoke: '只撤回本条授权。原会话和在途任务将按此依据重新核验，不能自动改走其他授权。',
  accept: '只接收勾选的能力。确认接收后还需要投放。',
  narrow: '移除的能力不能在本条授权内补回。原任务继续时会重新核验。',
  withdraw: '退出后将不再按这条授权提供服务。恢复使用需要新的授权。',
  activate: '从现在开始允许符合用途和范围的请求。每次调用仍须通过权限和费用核验。',
  stop: '停止接收新任务。可为原任务指定收尾时间，留空立即停止。收尾期内仍需有效授权。',
  setDefault: '仅影响此空间以后自动选择的新对话。已有会话、工作区和待办继续沿用原版。',
  pilot: '试点仅适用于同时具备默认版和目标版资格的成员，按自然人去重，最多 100 人。',
}
const intro = {
  grants: '提供方管理每条授权。申请人和个人直授的受益人都不能审批这条授权。',
  sponsors: '本空间的代付申请与历史。请逐项核对使用方、助手版本、授权范围和到期时间。',
  bindings: '核对接收对象和费用归属。可在提供方允许的范围内收窄，接收后前往投放管理。',
  deployments: '投放后再指定默认版和试点。不同付款方或能力范围的授权需要在使用时明确选择。',
}
let key = requestId()
watch([fields, automatic, members, until], () => {
  key = requestId()
})
function close() {
  selected.value = undefined
  action.value = undefined
  impact.value = undefined
}
async function refresh() {
  close()
  rows.value = []
  rows.value = await sharingList(props.tab)
}
async function loadVersions() {
  const pageToken = nextVersionPage.value
  try {
    const page = await listStudio({ kind: 'versions', state: 'active', ...(pageToken ? { pageToken } : {}) })
    if (page.kind !== 'versions' || !page.items.length) throw Error('请先发布一个版本，再发起授权')
    versions.value = pageToken ? [...versions.value, ...page.items] : page.items
    nextVersionPage.value = page.nextPageToken
  } catch (cause) {
    versions.value = []
    nextVersionPage.value = undefined
    throw cause
  }
}
async function beginGrant() {
  close()
  nextVersionPage.value = undefined
  await loadVersions()
  issuing.value = true
}
onMounted(() =>
  run(async () => {
    await refresh()
    if (canIssue && current.value.split('/').length === 4) await beginGrant()
  }),
)
function choices(row: AgentPath) {
  const list: SharingAction[] = []
  if (props.tab === 'sponsors' && isGrant(row)) {
    const op = sponsorshipAction(row, principal.value?.space)
    if (op) list.push(op)
  }
  if (props.tab === 'grants' && isGrant(row)) {
    if (row.state === 'pending') list.push('approve')
    if (['approved', 'accepted', 'active', 'stopped'].includes(row.state) && row.fields.length > 1)
      list.push('restrict')
    if (row.state !== 'revoked' && (row.state !== 'pending' || row.author === principal.value?.actor))
      list.push('revoke')
  }
  if (props.tab === 'bindings') {
    if (row.state === 'approved') list.push('accept')
    if (['accepted', 'active'].includes(row.state) && row.fields.length > 1) list.push('narrow')
    if (['accepted', 'active', 'stopped'].includes(row.state)) list.push('withdraw')
  }
  if (props.tab === 'deployments' && isDeployment(row)) {
    if (row.state === 'accepted') list.push('activate')
    if (row.state === 'active') {
      if (row.purpose === 'chat' && row.targetKind === 'space' && row.automatic && !row.default)
        list.push('setDefault', 'pilot')
      list.push('stop')
    }
  }
  return list.filter((name) => can((props.tab === 'sponsors' ? 'grants' : props.tab) + '.' + name))
}
function unavailable(row: AgentPath, op: SharingAction) {
  if (busy.value) return '正在更新，请稍候再操作'
  if (!['withdraw', 'revoke', 'unsponsor'].includes(op) && row.expiresMs <= Date.now())
    return '授权已到期，请向提供方申请新授权'
  if (!paymentReady(row) && ['accept', 'activate', 'pilot', 'setDefault'].includes(op))
    return row.sponsorship === 'revoked'
      ? '代付已终止，请向提供方申请新授权'
      : '请等待代付空间负责人同意后再办理'
  if (
    op === 'approve' &&
    isGrant(row) &&
    (row.author === principal.value?.actor ||
      (row.targetKind === 'member' && row.target === principal.value?.actor))
  )
    return '申请人和受益人不能自审，请由另一位独立审批人处理'
  if (
    op === 'sponsor' &&
    isGrant(row) &&
    (row.author === principal.value?.actor ||
      (row.targetKind === 'member' && row.target === principal.value?.actor))
  )
    return '申请人和个人受益人不能同意代付，请由独立的代付空间负责人处理'
  if (op === 'pilot' && isDeployment(row)) {
    if (
      rows.value
        .filter(isDeployment)
        .some((item) => item.agentId === row.agentId && (item.pilot || item.pilotPaused))
    )
      return '已有试点，请在到期后重新打开'
    if (!pilotBaseline(row, rows.value.filter(isDeployment)))
      return '请先将同一空间、费用和能力范围一致的其他版本设为默认'
  }
  return ''
}
function prepare(row: AgentPath, op: SharingAction) {
  return run(async () => {
    close()
    if ((op === 'revoke' || op === 'restrict') && can('grants.impact')) impact.value = await grantImpact(row)
    fields.value = [...row.fields]
    automatic.value = false
    members.value = until.value = ''
    selected.value = row
    action.value = op
    key = requestId()
  })
}
const reason = computed(() => {
  const op = action.value,
    row = selected.value
  if (!op || !row) return '请先选择记录'
  const issue = unavailable(row, op)
  if (issue) return issue
  if ((op === 'narrow' || op === 'restrict') && row.fields.length === fields.value.length)
    return '请至少去掉一项可选能力'
  if (op === 'pilot') {
    if (!pilotMembers(members.value)) return '请填写 1 至 100 个不重复的成员编号'
    return untilIssue(Date.parse(until.value), Math.min(row.expiresMs, base.value?.expiresMs ?? 0))
  }
  if (op === 'stop' && until.value) return untilIssue(Date.parse(until.value), row.expiresMs)
  return ''
})
function apply() {
  const op = action.value,
    row = selected.value
  if (!op || !row || reason.value) return
  const extra =
    op === 'accept' || op === 'narrow' || op === 'restrict'
      ? { fields: fields.value }
      : op === 'activate'
        ? { automatic: automatic.value }
        : op === 'pilot'
          ? { members: pilotMembers(members.value), expiresMs: Date.parse(until.value) }
          : op === 'stop' && until.value
            ? { finishUntil: Date.parse(until.value) }
            : {}
  return run(
    async () => {
      await updateSharing(row, op, key, extra)
      await refresh()
    },
    row.title + ' · v' + row.version + ' 已完成「' + actions[op] + '」',
  )
}
function sent() {
  issuing.value = false
  return run(refresh, '授权已提交，等待独立审批。')
}
</script>

<template>
  <section class="p-stack">
    <div class="p-between">
      <p class="p-muted">{{ intro[tab] }}</p>
      <div v-if="!issuing" class="p-row">
        <Btn class="secondary" :why="busy && '正在加载，请稍候'" @click="run(refresh)"><RefreshCw />刷新</Btn>
        <Btn v-if="canIssue" class="primary" :why="busy && '正在读取版本，请稍候'" @click="run(beginGrant)"
          ><Plus />发起授权</Btn
        >
      </div>
    </div>
    <p v-if="success" class="p-success" role="status">{{ success }}</p>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <GrantRequest
      v-if="issuing"
      :versions="versions"
      :more="!!nextVersionPage"
      :loading="busy"
      @load="run(loadVersions)"
      @cancel="issuing = false"
      @sent="sent"
    />
    <template v-else>
      <label v-if="rows.length" class="p-field"
        >筛选记录<input
          v-model="query"
          type="search"
          placeholder="按助手名称、编号、接收方或授权编号筛选"
          @input="close"
      /></label>
      <p v-if="!visible.length && !error && !busy" class="p-panel p-muted">
        {{ query ? '没有匹配的记录。' : '当前没有可查看的记录。' }}
      </p>
      <article v-for="row in visible" :key="row.basisId" class="p-panel p-stack">
        <div class="p-between">
          <h2>{{ row.title }} · v{{ row.version }}</h2>
          <div class="p-row">
            <span class="p-badge">{{
              row.sponsorship === 'revoked'
                ? '代付已终止'
                : row.state === 'approved' && row.sponsorship === 'pending'
                  ? '待代付同意'
                  : stages[row.state]
            }}</span>
            <span v-if="row.expiresMs <= Date.now()" class="p-badge">已过期</span>
            <template v-if="isDeployment(row) && row.state === 'active'">
              <span v-if="row.default" class="p-badge">默认版</span>
              <span v-if="row.pilotPaused" class="p-badge">试点已暂停，请核对原基线与授权修订</span>
              <span v-else-if="row.pilotExpiresMs" class="p-badge"
                >试点至 {{ date(row.pilotExpiresMs) }}</span
              >
              <span v-if="row.automatic === false" class="p-badge">仅明确选择</span>
            </template>
          </div>
        </div>
        <div class="p-row">
          <strong>{{ row.targetKind === 'space' ? '空间' : '个人' }} · {{ row.target }}</strong>
          <span>{{ purposes[row.purpose] }}</span>
          <span>{{ payerLabel(row) }}</span>
          <span>有效期至 {{ date(row.expiresMs) }}</span>
        </div>
        <p>{{ row.fields.map((field) => fieldLabels[field]).join('、') }}</p>
        <p v-if="row.sponsorship === 'revoked'" class="p-muted">
          不能再按此授权新增代付费用。已结算费用和独立获准的历史查阅不受影响。
        </p>
        <p v-if="isDeployment(row) && row.activatedMs">
          投放生效 {{ date(row.activatedMs) }}
          <template v-if="row.stoppedMs"> · 停止新增 {{ date(row.stoppedMs) }}</template>
          <template v-if="row.finishUntil"> · 原任务最晚收尾 {{ date(row.finishUntil) }}</template>
        </p>
        <p class="p-muted">
          <template v-if="isGrant(row)">申请人 {{ row.author }} · </template>助手 {{ row.agentId }} · 授权
          {{ row.basisId }} · 修订 {{ row.revision }}
        </p>
        <div v-if="action && selected?.basisId === row.basisId" class="p-stack confirmation">
          <strong>{{ actions[action] }}</strong>
          <p>{{ message[action] }}</p>
          <p v-if="impact" role="status">
            涉及 {{ impact.sessions }} 个会话，其中有 {{ impact.unfinishedJobs }} 项任务尚未结清。
          </p>
          <div
            v-if="action === 'accept' || action === 'narrow' || action === 'restrict'"
            class="p-row"
            role="group"
            :aria-label="action === 'restrict' ? '提供方授权范围' : '接收范围'"
          >
            <span>文字为必选</span>
            <label v-for="item in row.fields.filter((key) => key !== 'text')" :key="item">
              <input v-model="fields" type="checkbox" :value="item" /> {{ fieldLabels[item] }}
            </label>
          </div>
          <label v-if="action === 'activate' && row.targetKind === 'space' && row.purpose === 'chat'">
            <input v-model="automatic" type="checkbox" /> 允许在费用和能力范围相同的版本间自动选择
          </label>
          <template v-if="action === 'pilot'">
            <p v-if="base">
              当前默认 v{{ base.version }}，最晚试点至 {{ date(Math.min(row.expiresMs, base.expiresMs)) }}
            </p>
            <label class="p-field"
              >试点成员编号<textarea
                v-model="members"
                rows="3"
                placeholder="用逗号、空格或换行分隔"
              ></textarea>
            </label>
          </template>
          <label v-if="action === 'pilot' || action === 'stop'" class="p-field"
            >{{ action === 'pilot' ? '试点截止时间' : '原任务收尾时间（可选）' }}
            <input v-model="until" type="datetime-local" />
          </label>
          <div class="p-actions">
            <Btn class="secondary" :why="busy && '正在处理，请稍候再关闭'" @click="close">取消</Btn>
            <Btn class="primary" :why="reason" @click="apply">确认{{ actions[action] }}</Btn>
          </div>
        </div>
        <div v-else-if="choices(row).length" class="p-row">
          <Btn
            v-for="op in choices(row)"
            :key="op"
            class="secondary"
            :why="unavailable(row, op)"
            @click="prepare(row, op)"
            >{{ actions[op] }}</Btn
          >
        </div>
      </article>
    </template>
  </section>
</template>
<style scoped>
.confirmation {
  border-top: 1px solid var(--line);
  padding-top: 16px;
}
</style>
