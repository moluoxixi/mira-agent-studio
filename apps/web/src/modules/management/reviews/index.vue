<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import {
  ClipboardCheck,
  Settings2,
  ChevronRight,
  Boxes,
  ListChecks,
  RefreshCw,
  Check,
  ArrowUpRight,
} from '@lucide/vue'
import { current, go } from '../../../router/navigation'
import { team, state, member } from '../../../composables/useSession'
import { admin, publish } from '../../../permissions/access'
import { act, refresh } from '../../../composables/useWorkspace'
import { requestBusiness } from './api'
import { ui, attempt } from '../../../composables/useUi'
import { dateTime } from '../../../utils/time'
import type { BusinessView } from '@mira/domain/business'
import { reviewLabel, type Review } from '@mira/domain/web'
import { liveOf, canPublish } from '@mira/domain/types'
import { skillRelease } from '../../resources/skills/public'
import Modal from '../../../components/Modal/index.vue'
import { ConfigDiff } from '../../workbench/agent/ui'
import QualityProof from './components/QualityProof/index.vue'
import Empty from '../../../components/Empty/index.vue'
import { InboxTarget } from '../../workbench/inbox/ui'
import { useInboxTarget } from '../../workbench/inbox/public'
const { target, missing, deny } = useInboxTarget(current.value.split('/')[1])
const tab = ref('待审核'),
  modal = ref(''),
  key = ref(''),
  note = ref('')
const tests = ref(!!team.value.requireTests),
  review = ref(!!team.value.requireReview),
  tasks = ref(!!team.value.approveTasks)
const reviews = computed(() => team.value.reviews || [])
const list = computed(() =>
  reviews.value.filter((r) =>
    tab.value === '我的申请'
      ? r.user === state.value.me.id
      : tab.value === '待审核'
        ? r.status === 'pending'
        : r.status !== 'pending',
  ),
)
const linked = computed(() => {
  const item = reviews.value.find((r) => r.id === target.value)
  if (!item || item.user === state.value.me.id) return item
  if (!publish.value || item.assigned !== state.value.me.id) return
  if (team.value.absences?.some((a) => a.user === state.value.me.id && a.until > Date.now())) return
  return item
})
const chosen = computed(() => (missing.value ? undefined : reviews.value.find((r) => r.id === key.value)))
watch(linked, (item) => {
  if (target.value && key.value && !item) deny()
})
const agent = computed(() => team.value.agents.find((a) => a.id === chosen.value?.agent))
const cfg = computed(() =>
  chosen.value?.restore
    ? agent.value?.releases.find((r) => r.v === chosen.value?.restore)?.config
    : agent.value?.draft,
)
const live = computed(() => agent.value && liveOf(agent.value)?.config)
const releaseSkills = computed(() =>
  publish.value && cfg.value ? skillRelease(cfg.value, agent.value?.id, false) : undefined,
)
const score = computed(() => chosen.value?.proof?.score)
const eligible = computed(() =>
  team.value.members.filter(
    (m) =>
      !m.digital &&
      canPublish(m.role) &&
      !team.value.absences?.some((a) => a.user === m.id && a.until > Date.now()),
  ),
)
const ruleIssue = computed(() =>
  (review.value || tasks.value) && eligible.value.length < 2
    ? '缺少另一位在岗审核人，请先在团队与权限中邀请或指定发布人'
    : '',
)
const hours = ref(team.value.reviewHours || 24)
const away = ref(''),
  delegate = ref(''),
  daysAway = ref(1)
const businessApprovers = ref<string[]>([])
const substitutes = computed(() =>
  team.value.members.filter(
    (m) =>
      !m.digital &&
      (canPublish(m.role) || businessApprovers.value.includes(m.id)) &&
      !team.value.absences?.some((a) => a.user === m.id && a.until > Date.now()),
  ),
)
watch(away, () => {
  delegate.value = ''
})
async function setAway(id: string, restore = false) {
  if (
    await act(
      {
        op: 'review.absence',
        id,
        delegate: delegate.value,
        until: restore ? 0 : Date.now() + daysAway.value * 86400000,
      },
      restore ? '已恢复在岗' : '已按当前权限转交待审申请',
    )
  ) {
    away.value = ''
    delegate.value = ''
  }
}
const scope = (r: Review) =>
  r.audience === 'team'
    ? '团队全员'
    : r.audience === 'private'
      ? '仅负责人'
      : '负责人和 ' + r.members.map(member).join('、')
const busy = computed(() => (ui.pending ? '正在处理，请稍候' : ''))
const selfWhy = computed(() =>
  chosen.value?.user === state.value.me.id
    ? '需要另一位发布人或管理员审核'
    : chosen.value?.assigned !== state.value.me.id
      ? '请由当前指派的审核人处理，缺少人选时请管理员重新分配'
      : '',
)
async function update() {
  const refreshed = await attempt(async () => {
    await refresh()
    return true
  })
  if (!target.value) return
  const item = linked.value
  if (!refreshed || !item) return deny()
  tab.value = item.user === state.value.me.id ? '我的申请' : item.status === 'pending' ? '待审核' : '处理记录'
  if (!key.value) open(item)
}
onMounted(update)
function open(r: Review) {
  key.value = r.id
  note.value = ''
  modal.value = 'detail'
}
function closeDetail() {
  modal.value = key.value = target.value = ''
  note.value = ''
}
watch(missing, closeDetail)
async function policy() {
  tests.value = !!team.value.requireTests
  review.value = !!team.value.requireReview
  tasks.value = !!team.value.approveTasks
  hours.value = team.value.reviewHours || 24
  away.value = delegate.value = ''
  businessApprovers.value = []
  modal.value = 'policy'
  if (admin.value) {
    const id = team.value.id
    const result = await attempt(() => requestBusiness<BusinessView>({ team: id, op: 'list' }))
    if (team.value.id === id)
      businessApprovers.value =
        result?.settings?.rules
          .filter((rule) => rule.enabled && rule.until > Date.now())
          .flatMap((rule) => rule.approvers) || []
  }
}
async function save() {
  if (
    await act(
      {
        op: 'policy.update',
        review: review.value,
        tests: tests.value,
        approveTasks: tasks.value,
        reviewHours: hours.value,
      },
      '已更新审核设置',
    )
  )
    modal.value = ''
}
async function decide(status: string) {
  if (!chosen.value || busy.value) return
  if (
    status === 'approved' &&
    !confirm('审核通过后将立即发布给「' + scope(chosen.value) + '」。确认发布吗？')
  )
    return
  if (
    await act(
      { op: 'review.decide', id: key.value, status, reason: note.value },
      status === 'approved' ? '已审核并发布' : status === 'withdrawn' ? '已撤回' : '已驳回',
    )
  )
    closeDetail()
  else if (target.value) await update()
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>审核中心</h1>
      <p>核对配置、试跑结果和使用范围，再决定是否上线。</p>
    </div>
    <div v-if="!missing && !target" class="row">
      <Btn tip="刷新申请" class="ico" @click="update"><RefreshCw /></Btn
      ><button v-if="admin" class="secondary" @click="policy"><Settings2 />审核设置</button>
    </div>
  </header>
  <InboxTarget v-if="missing" list="reviews" label="查看审核列表" />
  <p v-else-if="target && !key" class="hint" role="status">正在核对发布申请…</p>
  <div v-else class="stack">
    <div class="counters">
      <div class="web-card row">
        <span class="icon-sq"><ClipboardCheck /></span>
        <div class="grow">
          <p>发布申请</p>
          <strong>{{ reviews.filter((r) => r.status === 'pending').length }} 项待审核</strong>
        </div>
      </div>
      <button class="web-card row" @click="go(publish ? 'catalog/review' : 'catalog/mine')">
        <span class="icon-sq teal"><Boxes /></span>
        <div class="grow">
          <p>资源贡献</p>
          <strong>{{ publish ? (state.badge?.contributions || 0) + ' 项待审核' : '我的贡献' }}</strong>
        </div>
        <ChevronRight :size="16" />
      </button>
      <button class="web-card row" @click="go(publish ? 'tasks/review' : 'tasks')">
        <span class="icon-sq blue"><ListChecks /></span>
        <div class="grow">
          <p>运行审批</p>
          <strong>{{ publish ? (state.badge?.tasks || 0) + ' 项待审批' : '我的任务' }}</strong>
        </div>
        <ChevronRight :size="16" />
      </button>
    </div>
    <div class="row wrap">
      <div class="tabs slim">
        <button
          v-for="t in ['待审核', '我的申请', '处理记录']"
          :class="{ active: t === tab }"
          @click="tab = t"
        >
          {{ t }}
        </button>
      </div>
      <span class="hint push"
        >{{ team.requireReview ? '双人审核' : '发布人可直接上线' }} ·
        {{ team.requireTests ? '测试必须通过' : '测试可选' }}</span
      >
    </div>
    <div class="web-list" v-if="list.length">
      <div class="entry" v-for="r of list" :key="r.id">
        <div class="grow">
          <h3>{{ r.name }} · {{ r.restore ? '回滚 v' + r.restore : '发布' }}</h3>
          <p class="hint">{{ r.by }} · {{ dateTime(r.at) }} · {{ scope(r) }}</p>
          <p v-if="r.status === 'pending'" class="hint">
            {{ r.assigned ? '待 ' + member(r.assigned) + ' 处理' : '缺少审核人，请联系管理员分配' }}
            {{ r.deadline ? ' · ' + dateTime(r.deadline) + ' 前处理' : '' }}
          </p>
          <p v-if="r.note" class="clamp-two">{{ r.note }}</p>
        </div>
        <span class="pill" :class="r.status">{{ reviewLabel[r.status] }}</span><button
          class="text-btn"
          @click="open(r)"
        >
          查看详情<ChevronRight />
        </button>
      </div>
    </div>
    <Empty v-else title="暂无匹配的发布申请" detail="在编辑页保存草稿并提交审核后，发布人即可在这里处理。"
      ><button class="secondary" @click="go('agents')">查看团队 Agent<ArrowUpRight /></button
    ></Empty>
  </div>
  <Modal v-if="modal === 'policy'" title="团队审核设置" :exit="() => (modal = '')">
    <div class="stack">
      <label class="web-check"
        ><input type="checkbox" v-model="review" />发布、回滚和资源共享必须由另一位发布人或管理员审核</label
      >
      <label class="web-check"
        ><input type="checkbox" v-model="tests" />上线前必须成功试跑，并通过所有必过题目</label
      >
      <label class="web-check"
        ><input type="checkbox" v-model="tasks" />线上对话与 A2A 发起的任务需要另一位发布人批准</label
      >
      <label class="field"
        ><span>超时提醒或转交（小时）</span><input type="number" min="1" max="720" v-model.number="hours"
      /></label>
      <p v-if="ruleIssue" class="info warn">
        {{ ruleIssue }} <button class="text-btn" @click="go('team')">分配发布人</button>
      </p>
      <p v-else-if="review || tasks" class="info warn">
        请确保团队中有两位可审核的成员。运行审批以发起任务为单位，包含其协作步骤。编辑者仍可试跑草稿和协作流程，需审批的
        MCP 操作必须发布后从工作台提交。
      </p>
      <details>
        <summary>休假与转交</summary>
        <div class="stack small">
          <p v-for="a in team.absences?.filter((a) => a.until > Date.now())">
            {{ member(a.user) }} → {{ a.delegate ? member(a.delegate) : '待分配' }}，至
            {{ dateTime(a.until) }} <button class="text-btn" @click="setAway(a.user, true)">结束休假</button>
          </p>
          <label class="field"
            >休假人<select v-model="away">
              <option value="">请选择</option>
              <option v-for="m in substitutes" :value="m.id">{{ m.name }}</option>
            </select></label
          >
          <label class="field"
            >代理人<select v-model="delegate">
              <option value="">请选择</option>
              <option v-for="m in substitutes.filter((m) => m.id !== away)" :value="m.id">
                {{ m.name }}
              </option>
            </select></label
          >
          <label class="field"
            >休假天数<input type="number" min="1" max="365" v-model.number="daysAway"
          /></label>
          <Btn
            class="secondary"
            :why="
              !away || !delegate || away === delegate || daysAway < 1
                ? '请选择两位不同的审核人，并填写天数'
                : busy
            "
            @click="setAway(away)"
            >立即办理转交</Btn
          >
          <p class="hint">代理人须有原申请所需的权限。无人符合时保留申请并提醒管理员。</p>
        </div>
      </details>
      <p class="hint">变更规则保留在变更日志中。已发布版本继续沿用当前的授权范围。</p>
    </div>
    <template #footer
      ><button class="secondary" @click="modal = ''">取消</button
      ><Btn class="primary" :why="busy || ruleIssue" @click="save">保存设置</Btn></template
    >
  </Modal>
  <Modal v-if="modal === 'detail' && chosen" title="发布申请" :width="600" :exit="closeDetail">
    <div class="stack">
      <div class="row">
        <h3 class="grow">{{ chosen.name }}</h3>
        <span class="pill" :class="chosen.status">{{ reviewLabel[chosen.status] }}</span>
      </div>
      <div class="summary-table">
        <div><span>申请人</span>{{ chosen.by }} · {{ dateTime(chosen.at) }}</div>
        <div>
          <span>申请内容</span>{{ chosen.restore ? '回滚到 v' + chosen.restore : '草稿修订 ' + chosen.rev }}
        </div>
        <div><span>使用范围</span>{{ scope(chosen) }}</div>
        <div><span>版本说明</span>{{ chosen.note || '未填写' }}</div>
        <div v-if="chosen.decided">
          <span>处理结果</span>{{ chosen.reviewer || '系统' }} · {{ dateTime(chosen.decided) }} ·
          {{ chosen.reason || reviewLabel[chosen.status] }}
        </div>
      </div>
      <div class="info" v-if="chosen.proof">
        <strong>提交时的试跑依据</strong>
        <p>
          题集 r{{ chosen.proof.checkRev }} · {{ chosen.proof.ruleVersion || '旧版评分规则' }} ·
          {{ chosen.proof.runId || '未附成功试跑' }}
        </p>
        <p v-if="score">通过 {{ score.passed }} · 未通过 {{ score.failed }} · 未验证 {{ score.untested }}</p>
        <p v-for="(c, index) in chosen.proof.checks" :key="c.id">
          {{ index + 1 }}. {{ c.required ? '必过' : '选做' }} ·
          {{ c.passed === undefined ? '未验证' : c.passed ? '通过' : '未通过' }} · {{ c.runId || '暂无记录' }}
        </p>
        <p v-if="chosen.pilot?.length">试点成员 {{ chosen.pilot.map(member).join('、') }}</p>
      </div>
      <QualityProof v-if="chosen.proof" :review="chosen" />
      <p class="hint" v-for="change in chosen.transfers">
        {{ dateTime(change.at) }} · {{ change.reason }} {{ change.to ? member(change.to) : '' }}
      </p>
      <template v-if="chosen.status === 'pending' && cfg">
        <strong>{{ live ? '与在线版本的差异' : '待发布配置' }}</strong>
        <ConfigDiff :before="live" :after="cfg" />
        <p v-if="releaseSkills?.issue" class="info warn">{{ releaseSkills.issue }}</p>
        <div v-else-if="releaseSkills?.restricted?.length" class="info">
          <strong>专属技能仍按原范围使用</strong>
          <div v-for="item in releaseSkills.restricted">{{ item }}</div>
        </div>
        <details v-if="live">
          <summary>查看完整配置</summary>
          <ConfigDiff :after="cfg" />
        </details>
        <label class="field" v-if="publish"
          ><span>审核意见</span
          ><textarea rows="3" v-model="note" maxlength="240" placeholder="驳回时请说明需要修改的内容" />
        </label>
      </template>
    </div>
    <template #footer>
      <button class="secondary" @click="closeDetail">关闭</button>
      <template v-if="chosen.status === 'pending'">
        <Btn class="text-btn" v-if="chosen.user === state.me.id" :why="busy" @click="decide('withdrawn')"
          >撤回</Btn
        >
        <template v-if="publish">
          <Btn
            class="secondary"
            :why="busy || selfWhy || (!note.trim() ? '填写意见后可以驳回' : '')"
            @click="decide('rejected')"
            >驳回</Btn
          >
          <Btn class="primary" :why="busy || selfWhy || releaseSkills?.issue" @click="decide('approved')"
            ><Check />通过并发布</Btn
          >
        </template>
      </template>
    </template>
  </Modal>
</template>
<style scoped>
.counters {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}
.counters .web-card {
  text-align: left;
  gap: 14px;
  white-space: normal;
}
.counters button:hover {
  border-color: #bdb3fa;
}
.counters strong {
  font-size: 16px;
}
.counters p {
  font-size: 12px;
  color: var(--soft);
  margin-bottom: 2px;
}
@media (max-width: 850px) {
  .counters .web-card {
    padding: 14px 12px;
    gap: 8px;
  }
  .icon-sq {
    display: none;
  }
  .counters strong {
    font-size: 14px;
  }
}
@media (max-width: 540px) {
  .counters {
    gap: 8px;
  }
  .counters .web-card {
    padding: 12px 9px;
  }
  .counters svg {
    display: none;
  }
  .counters strong {
    font-size: 12px;
  }
}
</style>
