<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight } from '@lucide/vue'
import { canPublish, roles, type Action } from '@mira/domain/types'
import {
  copyFollowUp,
  copyOutcomes,
  distributionModes,
  distributionPurposes,
  distributionStates,
  type DistributionView,
  type SkillListing,
} from '@mira/domain/skill-distribution'
import type { DistributionMode } from '@mira/contracts/skills'
import { admin } from '../../../../../permissions/access'
import { dateTime } from '../../../../../utils/time'
import { show } from '../../../../../composables/useUi'
import { state, team } from '../../../../../composables/useSession'
import Modal from '../../../../../components/Modal/index.vue'

const props = defineProps<{
  record?: DistributionView
  records: DistributionView[]
  listing?: SkillListing
  mode?: DistributionMode
  busy: boolean
}>()
const emit = defineEmits<{
  apply: [action: Action]
  dismiss: []
  switchMode: [listing: SkillListing, mode: DistributionMode]
}>()
const labels = {
  request: '提交申请',
  approve: '批准分发',
  reject: '驳回',
  cancel: '撤销申请',
  install: '确认接收',
  transfer: '移交责任',
  revoke: '撤回团队授权',
  reopen: '解除限制',
  report: '提交处置回执',
  close: '复核结案',
  return: '退回补充',
}
type Operation = keyof typeof labels
const r = props.record,
  offer = props.listing
const mode = r?.mode || props.mode!
const copy = mode === 'copy'
const recipient = r?.side !== 'source'
const item = (r || offer)!
const local = computed(() => (r?.local ? team.value.skills.find((s) => s.id === r.local) : undefined))
const related = computed(() =>
  props.records.filter(
    (d) => d.family === item.family && (recipient ? d.side === 'recipient' : d.teamId === r?.teamId),
  ),
)
const previous = computed(() =>
  !copy && offer
    ? related.value.find((d) => d.mode === 'reference' && d.state === 'installed' && d.version < item.version)
    : undefined,
)
const owners = computed(() => team.value.members.filter((m) => !m.digital && canPublish(m.role)))
const me = state.value.me.id
const owner = ref(previous.value?.owner || me)
const purpose = ref<string>(previous.value ? '升级现有引用' : distributionPurposes[0])
const outcome = ref(''),
  note = ref(''),
  confirmed = ref(false)
const name = ref(item.name)
const slug = ref(
  'skill-' +
    item.id
      .toLowerCase()
      .replace(/[^a-z0-9]/g, 'x')
      .slice(0, 12),
)
const op = ref<Operation | ''>(offer ? 'request' : '')
const canAct = computed<Operation[]>(() => {
  if (!r) return []
  const actions: Operation[] = []
  if (recipient) {
    if (r.state === 'approved') actions.push('install')
    if (r.state === 'pending' || r.state === 'approved') actions.push('cancel')
    if (r.followUp === 'needed') actions.push('report')
    if (['approved', 'installed'].includes(r.state) && (!r.followUp || r.followUp === 'needed'))
      actions.push('transfer')
  } else {
    if (r.state === 'pending') actions.push('approve', 'reject')
    if (r.followUp === 'reported') actions.push('close', 'return')
    if (r.blocked) actions.push('reopen')
    else if (
      !related.value.some((d) => d.blocked) &&
      ['approved', 'installed', 'pending', 'rejected'].includes(r.state)
    )
      actions.push('revoke')
  }
  return actions
})
const noteRequired = computed(() =>
  ['revoke', 'reopen', 'reject', 'report', 'close', 'return'].includes(op.value),
)
const stale = computed(() => !!r && props.records.find((d) => d.id === r.id)?.rev !== r.rev)
const disabled = (value: Operation) => {
  if (props.busy) return '正在处理，请待当前操作结束后重试'
  if (stale.value) return '记录已变化，请关闭后重新打开'
  if (r?.reviewIssue && ['approve', 'reject', 'close', 'return'].includes(value)) return r.reviewIssue
  if (value === 'report' && !admin.value && r?.owner !== me) return '请由当前责任人或接收团队管理员提交回执'
  if (value === 'install' && r?.needsOwner) return '原责任人已失去资格，请先移交责任'
  if (value === 'install' && !r?.current) return '该版本已下架，请向来源团队申请新版本'
  if (value === 'request' && previous.value?.needsOwner) return '请先在我方接收记录中移交原引用的责任人'
  if (value === 'transfer' && !admin.value && (r?.needsOwner || (r?.owner && r.owner !== me)))
    return '请由本团队管理员或当前责任人移交'
  if (value === 'transfer' && !owners.value.some((m) => m.id !== r?.owner))
    return '没有其他合格责任人，请先为团队增加发布人'
  return ''
}
const why = computed(() => {
  const value = op.value
  if (!value) return ''
  const reason = disabled(value)
  if (reason) return reason
  if (value === 'install' && !r?.upgrade) {
    if (copy && !name.value.trim()) return '请填写副本名称'
    if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug.value)) return '请使用小写字母、数字和单连字符填写标识'
    if (team.value.skills.some((s) => s.slug === slug.value)) return '标识已使用，请换一个'
  }
  if (value === 'transfer' && (!owner.value || r?.owner === owner.value)) return '请先选择其他责任人'
  if (value === 'report' && !outcome.value) return '请选择处置结果并核对导出件去向'
  if (noteRequired.value && !note.value.trim()) return '请填写本团队留存的处理说明'
  if (!confirmed.value) return '请先勾选确认，核对团队、版本和操作影响'
  return ''
})
const consequence = computed(() => {
  switch (op.value) {
    case 'revoke':
      return '撤回该团队对此 Skill 的全部版本，阻止再次申请。既有引用失效，已交付的副本进入处置流程。'
    case 'reopen':
      return '仅解除名单限制，接收团队必须重新申请。旧引用和批准保持失效。'
    case 'transfer':
      return copy
        ? '新责任人负责副本处置。本地 Skill 的编辑和授权权限保持原样。'
        : '该团队已接收和待接收的所有引用版本一并移交。'
    case 'cancel':
      return '取消本次申请和未使用的批准。已接收的其他版本保持不变。'
    case 'report':
      return '本地副本会被停用，已导出件需线下处理。提交后由来源团队复核回执。'
    case 'close':
      return '已核对接收方的处置声明及回执。本次跟进将结案，仅保留核对记录。'
    case 'return':
      return '接收团队需补充处置并重新提交。请通过已授权渠道另行沟通细节。'
    case 'reject':
      return '此次申请将关闭。需要长期阻止该团队重新申请时，请撤回团队授权。'
    default:
      return copy
        ? '独立副本包含说明与正文，接收团队可阅读、修改或导出。来源撤回后由接收团队负责处置。'
        : '引用仅供绑定和运行，不能阅读、导出或转授。来源撤回后，已发布助手也将无法使用。'
  }
})
function choose(value: Operation | '') {
  confirmed.value = false
  note.value = ''
  op.value = value
  if (value === 'transfer') owner.value = owners.value.find((m) => m.id !== r?.owner)?.id || ''
}
function apply() {
  if (!op.value || why.value) return
  emit('apply', {
    op: op.value,
    id: r?.id,
    rev: r?.rev,
    listing: offer?.id,
    version: item.version,
    mode,
    owner: owner.value,
    purpose: purpose.value,
    name: name.value,
    slug: slug.value,
    confirm: confirmed.value,
    outcome: outcome.value,
    note: note.value,
  })
}
const dismiss = () => emit('dismiss')
function inspectLocal() {
  if (!local.value) return
  const id = local.value.id
  dismiss()
  show('skill', { id, read: true })
}
</script>

<template>
  <Modal
    :title="offer ? (previous ? '申请升级引用' : '申请' + distributionModes[mode]) : '分发记录'"
    :width="590"
    :exit="dismiss"
  >
    <div class="stack distribution-detail">
      <div class="route">
        <span>{{ recipient ? item.teamName : team.name }}</span><ArrowRight />
        <span>{{ recipient ? team.name : item.teamName }}</span>
      </div>
      <div class="row wrap">
        <h3 class="grow">{{ item.name }}</h3>
        <span class="pill accent">{{ distributionModes[mode] }}</span>
        <button v-if="offer" class="text-btn" @click="emit('switchMode', offer, copy ? 'reference' : 'copy')">
          {{ copy ? '切换到受控引用' : '切换到独立副本' }}
        </button>
        <span v-if="r" class="pill">{{
          r.followUp ? copyFollowUp[r.followUp] : distributionStates[r.state]
        }}</span>
      </div>
      <div class="summary-table">
        <div>
          <span>来源版本</span
          >{{ r?.upgrade || previous?.version ? 'v' + (r?.upgrade || previous?.version) + ' → ' : '' }}v{{
            item.version
          }}
          · 共享版 {{ item.revision }}
        </div>
        <div v-if="offer"><span>公开摘要</span>{{ offer.description }}</div>
        <template v-if="r">
          <div><span>分发编号</span>{{ r.id }}</div>
          <div>
            <span>{{ recipient ? '来源团队' : '接收团队' }} ID</span>{{ r.teamId }}
          </div>
          <div><span>用途</span>{{ r.purpose }}</div>
          <div v-if="local">
            <span>本地 Skill</span>{{ local.name }} · {{ local.slug }} ·
            {{ local.enabled ? '已启用' : '已停用' }}
          </div>
          <div>
            <span>责任人</span
            >{{
              recipient
                ? r.ownerName || (r.needsOwner ? '原责任人已失去资格，请移交' : '接收人本人')
                : '由接收团队指定并跟进'
            }}
          </div>
          <div v-if="r.outcome"><span>处置声明</span>{{ copyOutcomes[r.outcome] }}</div>
          <div v-if="r.receipt"><span>回执编号</span>{{ r.receipt }}</div>
        </template>
      </div>
      <p v-if="r?.blocked" class="info">此团队已被移出接收名单，解除限制后才能重新申请。</p>
      <p v-if="r?.unavailable" class="info">引用已暂停。请核实责任人资格，并联系来源团队复核共享授权。</p>
      <p v-if="r?.upgrade || previous" class="info">
        确认升级后新增可用版本。已绑定的助手仍固定使用原版，需另行切换并重新发布。
      </p>
      <template v-if="op">
        <h4>{{ labels[op] }}</h4>
        <p class="info">{{ consequence }}</p>
        <p class="hint" v-if="['request', 'approve', 'install'].includes(op)">
          不分发附件、业务连接或人员身份。使用 MCP 数据需要接收团队独立授权。
        </p>
        <label v-if="op === 'request'" class="field">
          <span>申请用途</span>
          <select v-model="purpose" @change="confirmed = false">
            <option
              v-for="p in distributionPurposes.filter((p) => p !== '升级现有引用' || previous)"
              :key="p"
            >
              {{ p }}
            </option>
          </select>
        </label>
        <label v-if="op === 'transfer' || (op === 'request' && !previous)" class="field">
          <span>{{ op === 'transfer' ? '新责任人' : '本团队责任人' }}</span>
          <select v-model="owner" @change="confirmed = false">
            <option v-for="m in owners.filter((m) => m.id !== r?.owner)" :key="m.id" :value="m.id">
              {{ m.name }} · {{ roles[m.role] }}
            </option>
          </select>
        </label>
        <p v-else-if="offer && previous" class="hint">
          沿用现有责任人 · {{ previous.ownerName || '待移交' }}
        </p>
        <template v-if="op === 'install' && !r?.upgrade">
          <label v-if="copy" class="field"
            ><span>副本名称</span><input maxlength="40" v-model="name" @input="confirmed = false"
          /></label>
          <label class="field"
            ><span>本团队英文标识</span><input maxlength="64" v-model.trim="slug" @input="confirmed = false"
          /></label>
        </template>
        <label v-if="op === 'report'" class="field">
          <span>已交付副本的处置结果</span>
          <select v-model="outcome" @change="confirmed = false">
            <option value="">请选择处置结果</option>
            <option v-for="(title, key) in copyOutcomes" :key="key" :value="key">{{ title }}</option>
          </select>
        </label>
        <label class="field" v-if="noteRequired">
          <span>本团队处理说明</span>
          <textarea
            v-model="note"
            maxlength="180"
            rows="2"
            placeholder="仅本团队可见，请勿填写私人材料、凭据或业务原文"
            @input="confirmed = false"
          />
        </label>
        <label class="web-check">
          <input type="checkbox" v-model="confirmed" />
          已核对双方团队、来源 v{{ item.version }} 和以上影响，确认{{ labels[op] }}。
        </label>
      </template>
      <template v-else-if="r">
        <p v-if="r.state === 'installed' && !r.followUp" class="hint">{{ consequence }}</p>
        <button v-if="local" class="text-btn to-library" @click="inspectLocal">
          查看本地版本<ArrowRight />
        </button>
        <h4>处理记录</h4>
        <ol class="history">
          <li v-for="(e, i) in r.events" :key="i">
            <strong>{{ e.action }}</strong>
            <p class="hint">
              {{ dateTime(e.at) }} · {{ e.side === 'source' ? '来源团队' : '接收团队'
              }}{{ e.actor ? ' · ' + e.actor : '' }}
            </p>
            <p v-if="e.note">{{ e.note }}</p>
            <p v-if="e.outcome" class="hint">{{ copyOutcomes[e.outcome] }} · 回执 {{ e.receipt }}</p>
          </li>
        </ol>
      </template>
    </div>
    <template #footer>
      <button class="secondary" @click="op && r ? choose('') : dismiss()">
        {{ op && r ? '返回' : '关闭' }}
      </button>
      <Btn v-if="op" :why="why" class="primary" @click="apply">{{
        op === 'install' && r?.upgrade ? '确认升级' : labels[op]
      }}</Btn>
      <template v-else>
        <Btn
          v-for="(action, i) in canAct"
          :key="action"
          :why="disabled(action)"
          :class="
            ['revoke', 'cancel', 'reject', 'return'].includes(action)
              ? 'text-btn danger-text'
              : i === 0
                ? 'primary'
                : 'secondary'
          "
          @click="choose(action)"
          >{{ action === 'install' && r?.upgrade ? '确认升级' : labels[action] }}</Btn
        >
      </template>
    </template>
  </Modal>
</template>

<style scoped>
.distribution-detail {
  overflow-wrap: anywhere;
}
.route {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  color: var(--text);
}
.route svg {
  flex: none;
  color: var(--purple);
}
.to-library {
  align-self: flex-start;
}
.history {
  list-style: none;
  padding-left: 6px;
}
.history li {
  position: relative;
  padding: 0 0 15px 18px;
  border-left: 1px solid var(--line);
  font-size: 13px;
}
.history li:last-child {
  padding-bottom: 0;
  border-color: transparent;
}
.history li::before {
  content: '';
  position: absolute;
  left: -4px;
  top: 5px;
  border-radius: 50%;
  width: 7px;
  height: 7px;
  background: var(--purple);
}
.history .hint {
  margin-top: 3px;
}
</style>
