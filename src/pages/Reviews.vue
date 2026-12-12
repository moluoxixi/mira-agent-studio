<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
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
import { team, state, admin, publish, act, ui, member, go, refresh, attempt, dateTime } from '../studio'
import { reviewLabel, type Review } from '../../shared/web'
import { liveOf, scoreChecks } from '../../shared/types'
import Modal from '../components/Modal.vue'
import ConfigDiff from '../components/ConfigDiff.vue'
import Empty from '../components/Empty.vue'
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
const chosen = computed(() => reviews.value.find((r) => r.id === key.value))
const agent = computed(() => team.value.agents.find((a) => a.id === chosen.value?.agent))
const cfg = computed(() =>
  chosen.value?.restore
    ? agent.value?.releases.find((r) => r.v === chosen.value?.restore)?.config
    : agent.value?.draft,
)
const live = computed(() => agent.value && liveOf(agent.value)?.config)
const recent = computed(() =>
  state.value.runs.filter((r) => r.agentId === agent.value?.id && r.v === null && r.currentDraft),
)
const score = computed(() =>
  scoreChecks(
    agent.value?.checks,
    recent.value.filter((r) => r.currentCheck),
  ),
)
const scope = (r: Review) =>
  r.audience === 'team'
    ? '团队全员'
    : r.audience === 'private'
      ? '仅负责人'
      : '负责人和 ' + r.members.map(member).join('、')
const busy = computed(() => (ui.pending ? '正在处理，请稍候' : ''))
const selfWhy = computed(() =>
  chosen.value?.user === state.value.me.id && team.value.requireReview ? '需要另一位发布人或管理员审核' : '',
)
const update = () => attempt(() => refresh())
onMounted(update)
function open(r: Review) {
  key.value = r.id
  note.value = ''
  modal.value = 'detail'
}
function policy() {
  tests.value = !!team.value.requireTests
  review.value = !!team.value.requireReview
  tasks.value = !!team.value.approveTasks
  modal.value = 'policy'
}
async function save() {
  if (
    await act(
      { op: 'policy.update', review: review.value, tests: tests.value, approveTasks: tasks.value },
      '已更新审核设置',
    )
  )
    modal.value = ''
}
async function decide(status: string) {
  if (
    status === 'approved' &&
    !confirm('审核通过后将立即发布给「' + scope(chosen.value!) + '」。确认发布吗？')
  )
    return
  if (
    await act(
      { op: 'review.decide', id: key.value, status, reason: note.value },
      status === 'approved' ? '已审核并发布' : status === 'withdrawn' ? '已撤回' : '已驳回',
    )
  )
    modal.value = ''
}
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>审核中心</h1>
      <p>核对配置、试跑结果和使用范围，再决定是否上线。</p>
    </div>
    <div class="row">
      <Btn tip="刷新申请" class="ico" @click="update"><RefreshCw /></Btn
      ><button v-if="admin" class="secondary" @click="policy"><Settings2 />审核设置</button>
    </div>
  </header>
  <div class="stack">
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
        ><input type="checkbox" v-model="tests" />上线前必须成功试跑，并通过所有已保存的测试问题</label
      >
      <label class="web-check"
        ><input type="checkbox" v-model="tasks" />线上对话与 A2A 发起的任务需要另一位发布人批准</label
      >
      <p v-if="review || tasks" class="info warn">
        请确保团队中有两位可审核的成员。运行审批以发起任务为单位，包含其协作步骤。编辑者仍可试跑草稿和协作流程，需审批的
        MCP 操作必须发布后从工作台提交。
      </p>
      <p class="hint">变更规则保留在变更日志中。已发布版本继续沿用当前的授权范围。</p>
    </div>
    <template #footer
      ><button class="secondary" @click="modal = ''">取消</button
      ><Btn class="primary" :why="busy" @click="save">保存设置</Btn></template
    >
  </Modal>
  <Modal v-if="modal === 'detail' && chosen" title="发布申请" :width="600" :exit="() => (modal = '')">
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
      <template v-if="chosen.status === 'pending' && cfg">
        <div class="info" v-if="!chosen.restore">
          <strong>当前草稿成功试跑 {{ recent.filter((r) => r.status === 'done').length }} 次</strong>
          <template v-if="score"
            >测试通过 {{ score.passed }} 项 · 未通过 {{ score.failed }} 项 · 待验证
            {{ score.untested }} 项</template
          ><template v-else>没有设置关键词测试。</template>
        </div>
        <details v-if="agent?.checks?.length && !chosen.restore">
          <summary>查看测试要求</summary>
          <div v-for="c in agent.checks" class="role-note">
            {{ c.question }}<br />包含 {{ c.include.join('、') || '无' }} · 排除
            {{ c.exclude.join('、') || '无' }}
          </div>
        </details>
        <strong>{{ live ? '与在线版本的差异' : '待发布配置' }}</strong>
        <ConfigDiff :before="live" :after="cfg" />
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
      <button class="secondary" @click="modal = ''">关闭</button>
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
          <Btn class="primary" :why="busy || selfWhy" @click="decide('approved')"><Check />通过并发布</Btn>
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
