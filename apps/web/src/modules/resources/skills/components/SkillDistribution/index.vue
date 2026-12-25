<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, Boxes, Copy, Search } from '@lucide/vue'
import { requestSkillDistribution } from '../../api'
import { attempt, intoClipboard, toast } from '../../../../../composables/useUi'
import { refresh } from '../../../../../composables/useWorkspace'
import { state, team } from '../../../../../composables/useSession'
import {
  copyFollowUp,
  distributionModes,
  distributionStates,
  type DistributionView,
  type DistributionResult,
  type SkillListing,
} from '@mira/domain/skill-distribution'
import type { DistributionMode } from '@mira/contracts/skills'
import type { Action } from '@mira/domain/types'
import Empty from '../../../../../components/Empty/index.vue'
import SkillDistributionDialog from '../SkillDistributionDialog/index.vue'

const props = defineProps<{ listings: SkillListing[]; refreshKey: number; initial: string }>()
const emit = defineEmits<{ reload: []; consumed: []; submit: [] }>()
const sections = { browse: '可申请', received: '我方接收', sent: '分发名单', follow: '副本处置' }
type Section = keyof typeof sections
const section = ref<Section>('browse')
const records = ref<DistributionView[]>([])
const query = ref(''),
  filter = ref('all'),
  ready = ref(false),
  busy = ref(false)
const dialog = ref<{ record?: DistributionView; listing?: SkillListing; mode?: DistributionMode }>()
const match = (...fields: string[]) =>
  fields.join(' ').toLowerCase().includes(query.value.trim().toLowerCase())
const offers = computed(() => props.listings.filter((c) => match(c.name, c.teamName, c.description)))
const mine = (d: DistributionView) => d.side === 'recipient'
const needsAction = (d: DistributionView) =>
  mine(d)
    ? d.state === 'approved' || d.followUp === 'needed' || (d.needsOwner && d.state === 'installed')
    : d.state === 'pending' || d.followUp === 'reported'
function matches(d: DistributionView, value: Section) {
  if (value === 'follow') return !!d.followUp
  if (value === 'received') return mine(d)
  return value === 'sent' && !mine(d)
}
const count = (key: Section) => records.value.filter((d) => matches(d, key) && needsAction(d)).length
const rows = computed(() =>
  records.value
    .filter(
      (d) =>
        matches(d, section.value) &&
        match(
          d.name,
          d.teamName,
          d.id,
          d.teamId,
          d.ownerName || '',
          ...d.events.map((e) => e.receipt || ''),
        ) &&
        (filter.value === 'all' ||
          (filter.value === 'todo' && needsAction(d)) ||
          (filter.value === 'blocked' && d.blocked) ||
          filter.value === d.mode),
    )
    .sort((a, b) => Number(!!needsAction(b)) - Number(!!needsAction(a))),
)
function select(value: Section) {
  section.value = value
  filter.value = 'all'
  query.value = ''
}
function existing(c: SkillListing, mode: DistributionMode) {
  return records.value.find(
    (d) =>
      mine(d) &&
      d.family === c.family &&
      d.mode === mode &&
      d.version === c.version &&
      d.followUp !== 'closed' &&
      ['pending', 'approved', 'installed'].includes(d.state),
  )
}
function previous(c: SkillListing) {
  return records.value.find(
    (d) =>
      mine(d) &&
      d.family === c.family &&
      d.mode === 'reference' &&
      d.state === 'installed' &&
      d.version < c.version,
  )
}
function offerLabel(c: SkillListing, mode: DistributionMode) {
  const record = existing(c, mode)
  if (record)
    return (record.state === 'approved' ? '接收' : '查看') + (mode === 'reference' ? '引用' : '副本')
  if (mode === 'copy') return '申请副本'
  return previous(c) ? '申请升级' : '申请引用'
}
function open(c: SkillListing, mode: DistributionMode) {
  const record = existing(c, mode)
  dialog.value = record ? { record } : { listing: c, mode }
}
const label = (d: DistributionView) =>
  d.unavailable ? '引用已暂停' : d.followUp ? copyFollowUp[d.followUp] : distributionStates[d.state]
function color(d: DistributionView) {
  if (d.unavailable) return 'error'
  if (d.followUp === 'closed') return 'approved'
  if (needsAction(d)) return 'pending'
  return d.state === 'installed' ? 'approved' : d.state
}
const messages: Record<string, string> = {
  request: '申请已提交来源团队',
  approve: '已批准，请接收方确认版本',
  reject: '已驳回申请',
  cancel: '已撤销申请',
  install: '已接收，可在助手编辑页选择版本',
  transfer: '已移交责任人',
  revoke: '已撤回该团队全部引用，独立副本请跟进处置',
  reopen: '已解除限制，原授权不会恢复',
  report: '已提交处置回执',
  close: '已完成处置复核',
  return: '已退回接收方补充处置',
}
let sequence = 0
const identity = () => [team.value.id, state.value.me.id, state.value.role].join('/')
async function load() {
  const key = identity(),
    n = ++sequence
  const result = await attempt(() =>
    requestSkillDistribution<DistributionResult>({ team: team.value.id, op: 'list' }),
  )
  if (n !== sequence || key !== identity()) return
  records.value = result?.entries || []
  ready.value = !!result
  if (result && props.initial) {
    const offer = props.listings.find((c) => c.id === props.initial)
    if (offer) {
      const selected = existing(offer, 'copy')
      open(
        offer,
        selected && (selected.state === 'approved' || !existing(offer, 'reference')) ? 'copy' : 'reference',
      )
    }
    emit('consumed')
  }
}
watch(
  [() => props.refreshKey, () => state.value.stamp],
  () => {
    if (busy.value) return
    dialog.value = undefined
    void load()
  },
  { immediate: true },
)
async function run(data: Action) {
  if (busy.value) return
  const key = identity()
  busy.value = true
  sequence++
  const result = await attempt(() =>
    requestSkillDistribution<DistributionResult>({ ...data, team: team.value.id }),
  )
  if (key !== identity()) {
    busy.value = false
    return
  }
  if (result) {
    records.value = result.entries
    dialog.value = undefined
    if (data.op === 'request' || data.op === 'install') select('received')
    await attempt(() => refresh())
    emit('reload')
    toast(messages[data.op])
  } else {
    await load()
  }
  busy.value = false
}
</script>

<template>
  <section class="distribution stack" aria-label="企业 Skill 中心">
    <div class="row wrap">
      <div class="grow">
        <h2>跨团队分发</h2>
        <p class="hint">引用须逐版确认，原团队可随时撤回。独立副本由接收团队保管并跟进处置。</p>
      </div>
      <button class="text-btn" @click="intoClipboard(team.id)"><Copy />复制本团队 ID</button>
    </div>
    <div class="tool-row flexible">
      <div class="tabs slim">
        <button
          v-for="(title, key) in sections"
          :key="key"
          :class="{ active: section === key }"
          @click="select(key)"
        >
          {{ title }}<span v-if="count(key)">{{ count(key) }}</span>
        </button>
      </div>
      <div class="row wrap controls">
        <select class="auto" v-if="section !== 'browse'" v-model="filter" aria-label="筛选分发记录">
          <option value="all">全部记录</option>
          <option value="todo">待我方处理</option>
          <template v-if="section !== 'follow'">
            <option value="reference">受控引用</option>
            <option value="copy">独立副本</option>
            <option value="blocked">限制名单</option>
          </template>
        </select>
        <label class="search"
          ><Search /><input
            v-model="query"
            :placeholder="section === 'browse' ? '搜索名称或来源团队' : '搜索团队、技能或回执编号'"
        /></label>
      </div>
    </div>
    <p v-if="!ready" class="info">正在核对分发记录。加载失败时请刷新广场重试。</p>
    <template v-else-if="section === 'browse'">
      <div v-if="offers.length" class="web-grid">
        <article class="web-card stack" v-for="c in offers" :key="c.id">
          <div class="row">
            <span class="icon-sq"><Boxes /></span>
            <div class="grow">
              <h3>{{ c.name }}</h3>
              <small>{{ c.teamName }} · 源 v{{ c.version }} · 共享版 {{ c.revision }}</small>
            </div>
          </div>
          <p>{{ c.description }}</p>
          <p v-if="previous(c)" class="version">
            引用 v{{ previous(c)?.version }} <ArrowRight /> v{{ c.version }} 可申请升级
          </p>
          <div class="row wrap bottom">
            <button class="secondary sm" @click="open(c, 'reference')">
              {{ offerLabel(c, 'reference') }}
            </button>
            <button class="text-btn" @click="open(c, 'copy')">{{ offerLabel(c, 'copy') }}</button>
          </div>
        </article>
      </div>
      <Empty
        v-else
        title="暂无可申请的 Skill"
        :detail="
          query
            ? '请更换搜索条件。'
            : '请来源团队上架 Skill 并将本团队列入可见范围。也可以将本团队技能提交审核。'
        "
      >
        <button class="secondary" @click="emit('submit')">贡献资源</button>
      </Empty>
    </template>
    <div v-else-if="rows.length" class="web-list">
      <article v-for="d of rows" :key="d.id" class="entry">
        <div class="grow">
          <h3>{{ d.name }} · v{{ d.version }}</h3>
          <div class="hint">{{ distributionModes[d.mode] }} · 共享版 {{ d.revision }}</div>
        </div>
        <div class="grow">
          <div class="route">
            <span>{{ mine(d) ? d.teamName : '本团队' }}</span><ArrowRight /><span>{{
              mine(d) ? '本团队' : d.teamName
            }}</span>
          </div>
          <p class="hint">
            {{
              mine(d) ? '责任人 · ' + (d.ownerName || (d.needsOwner ? '待移交' : '接收时指定')) : d.purpose
            }}
          </p>
        </div>
        <div class="row wrap">
          <span class="pill" v-if="d.blocked">限制名单</span>
          <span class="pill" :class="color(d)">{{ label(d) }}</span>
        </div>
        <button class="text-btn" @click="dialog = { record: d }">
          {{ needsAction(d) ? '去处理' : '查看记录' }}<ArrowRight />
        </button>
      </article>
    </div>
    <Empty
      v-else
      :title="section === 'follow' ? '暂无待跟进的副本' : '没有符合条件的分发记录'"
      :detail="
        query || filter !== 'all'
          ? '请调整搜索或筛选条件。'
          : section === 'follow'
            ? '来源撤回后，已交付的独立副本会在此跟进处置和复核。'
            : section === 'sent'
              ? '本团队上架的 Skill 收到申请后，可在这里审批、查看名单和撤回。'
              : '从可申请列表选择 Skill，提交引用或副本申请。'
      "
    />
    <SkillDistributionDialog
      v-if="dialog"
      :key="dialog.record?.id || dialog.mode"
      :record="dialog.record"
      :listing="dialog.listing"
      :mode="dialog.mode"
      :records="records"
      :busy="busy"
      @apply="run"
      @switch-mode="open"
      @dismiss="dialog = undefined"
    />
  </section>
</template>

<style scoped>
.distribution {
  min-width: 0;
  overflow-wrap: anywhere;
}
.distribution h2 {
  margin-bottom: 5px;
}
.distribution .tool-row {
  margin: 0;
}
.distribution .grow {
  min-width: 0;
}
.controls,
.controls .search {
  max-width: 100%;
}
.route,
.version {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  font-size: 13px;
}
.route svg,
.version svg {
  width: 15px;
  height: 15px;
  color: var(--purple);
  flex: none;
}
.version {
  color: var(--purple);
  font-weight: 550;
}
@media (max-width: 680px) {
  .distribution .entry > .grow {
    flex-basis: 100%;
  }
  .controls {
    width: 100%;
  }
  .controls .search {
    flex: 1 1 160px;
  }
  .distribution .entry > button {
    margin-left: auto;
  }
}
</style>
