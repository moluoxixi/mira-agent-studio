<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { ref, computed, onMounted } from 'vue'
import { CirclePlus, ContactRound, RefreshCw } from '@lucide/vue'
import { can, principal, PlatformError } from '../../../../../utils/request/platform.ts'
import { current, leave } from '../../../../../router/navigation.ts'
import { ui } from '../../../../../composables/useUi.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { listStaff, staffOptions, changeStaff, type Commit, type StaffReply } from '../../client.ts'
import {
  attention,
  availableTabs,
  tabLabels,
  statuses,
  type Employee,
  type Tab,
  type Options,
} from '../../plan.ts'
import PlatformCases from '../../components/PlatformCases/index.vue'
import PlatformPlans from '../../components/PlatformPlans/index.vue'
import PlatformMemory from '../../components/PlatformMemory/index.vue'
import PlatformProfile from '../../components/PlatformProfile/index.vue'
import PlatformBaseline from '../../components/PlatformBaseline/index.vue'

const { busy, error, run, success } = useOperation()
const people = ref<Employee[]>([]),
  selectedId = ref(current.value.split('/')[1] ?? '')
const linkedCase = ref<string | undefined>(current.value.split('/')[2])
const options = ref<Options>({ staffIds: [], supervisors: [], releases: [], sources: [] })
const noStaffId = '暂无可用工号，请联系企业管理员登记岗位工号后刷新。'
const currentTab = ref<Tab>('cases'),
  creating = ref(false),
  draftId = ref(''),
  title = ref(''),
  supervisor = ref('')
const employee = computed(() => people.value.find((row) => row.staffId === selectedId.value))
const alerts = computed(() => (employee.value ? attention(employee.value) : { cases: 0, plans: 0 }))
const roster = computed(() =>
  people.value.map((person) => {
    const { cases, plans } = attention(person)
    return { person, todo: cases + plans }
  }),
)
const manager = computed(
  () => can('staff.supervise') && employee.value?.supervisor === principal.value?.actor,
)
const personal = computed(() => !!employee.value?.assignments.some((row) => row.mode === 'delegated'))
const tabs = computed(() =>
  availableTabs(
    employee.value?.state ?? '',
    can('staff.plan') || can('staff.trigger') || !!employee.value?.plans.length,
    can('staff.memory') && (manager.value || personal.value),
    manager.value && can('budget.baseline'),
  ),
)
const generation = ref(0)
const pending = ref(false)
const wait = computed(() =>
  busy.value ? '正在核对事项，完成后可继续' : pending.value ? '上次提交结果未确认，请先刷新核对' : '',
)
function denied(cause: unknown): never {
  if (cause instanceof PlatformError && [401, 403, 404].includes(cause.status)) {
    clear()
    people.value = []
    options.value = { staffIds: [], supervisors: [], releases: [], sources: [] }
    pending.value = false
    generation.value++
  }
  throw cause
}
async function load() {
  const [items, choices] = await Promise.all([listStaff(), staffOptions()]).catch(denied)
  people.value = items
  options.value = choices
  if (linkedCase.value && !employee.value?.cases.some((row) => row.caseId === linkedCase.value)) {
    linkedCase.value = undefined
    throw Error('原事项已移交或暂不可见，请从当前可见的事项中重新选择。')
  }
  if (selectedId.value && !employee.value) throw Error('原岗位已不可见，请从当前空间重新选择。')
  if (!selectedId.value) selectedId.value = items[0]?.staffId ?? ''
  if (!tabs.value.includes(currentTab.value)) currentTab.value = 'cases'
  pending.value = false
}
function clear() {
  ui.dirty = false
  creating.value = false
  error.value = ''
  success.value = ''
}
function change(id: string, tab: Tab = 'cases') {
  if (!leave() || busy.value) return
  clear()
  linkedCase.value = undefined
  selectedId.value = id
  currentTab.value = tab
}
function refresh() {
  if (!leave() || busy.value) return
  clear()
  generation.value++
  void run(load)
}
function create() {
  if (!leave() || busy.value) return
  clear()
  draftId.value = ''
  supervisor.value = manager.value ? (principal.value?.actor ?? '') : ''
  title.value = ''
  creating.value = true
}
const commit: Commit = async (op, input, message) => {
  if (busy.value || pending.value) return
  let reply: StaffReply | undefined
  await run(async () => {
    pending.value = true
    const response = await changeStaff(op, input).catch((e: unknown) => {
      if (e instanceof PlatformError && e.status >= 400 && e.status < 500 && e.code !== 'BAD_RESPONSE') {
        pending.value = false
        if (e.code === 'NOT_DUE') throw Error('尚未到计划时间，请按下次触发时间核对。')
        if (e.code === 'BUDGET_REVIEW') throw Error('预算或限额有变，请核对后重新保存计划。')
      }
      return denied(e)
    })
    ui.dirty = false
    creating.value = false
    if (op === 'create' && response.staffId) {
      selectedId.value = response.staffId
      currentTab.value = 'profile'
    }
    await load()
    reply = response
  }, message)
  return reply
}
onMounted(() => run(load))
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>数字员工</h1>
        <p>按工号跟进交办事项，管理岗位派工和个人限时委托。</p>
      </div>
      <div class="p-row">
        <Btn :why="busy && '正在核对，完成后可刷新'" @click="refresh"><RefreshCw />刷新</Btn>
        <Btn
          v-if="can('staff.admin')"
          type="primary"
          :why="
            wait ||
            (!options.staffIds.length && noStaffId) ||
            (!options.supervisors.length && '当前空间还没有在职且具备主管资格的成员')
          "
          @click="create"
          ><CirclePlus />新建档案</Btn
        >
      </div>
    </header>
    <p class="p-error" role="alert" v-if="error">
      {{ error }} <template v-if="pending">请先刷新核对原记录。</template>
    </p>
    <p class="p-success" role="status" v-if="success">{{ success }}</p>
    <div class="board">
      <section class="p-panel p-stack">
        <h2>岗位名册</h2>
        <p class="p-muted" v-if="!people.length">
          <template v-if="busy">正在读取名册…</template>
          <template v-else-if="!error && can('staff.admin') && !options.staffIds.length">{{
            noStaffId
          }}</template>
          <template v-else>暂无可见岗位。管理员可为已登记的工号创建试岗档案。</template>
        </p>
        <Btn
          text
          v-for="{ person, todo } in roster"
          :key="person.staffId"
          class="person"
          :why="wait"
          :aria-pressed="!creating && employee?.staffId === person.staffId"
          @click="change(person.staffId)"
        >
          <span
            ><strong>{{ person.title }}</strong
            ><small
              >{{ person.staffId }}<template v-if="todo"> · {{ todo }} 项待处理</template></small
            ></span
          >
          <span class="p-badge">{{ statuses[person.state] }}</span>
        </Btn>
      </section>
      <section class="p-panel p-stack" v-if="creating" @input="ui.dirty = true">
        <h2>创建试岗档案</h2>
        <label class="p-field"
          >企业工号<BaseSelect
            v-model:value="draftId"
            @update:value="ui.dirty = true"
            :options="[
              { value: '', label: '选择登记工号' },
              ...options.staffIds.map((id) => ({ value: id, label: id })),
            ]"
        /></label>
        <label class="p-field"
          >岗位名称<TrimInput maxlength="100" v-model="title" placeholder="例如 门店盘点员"
        /></label>
        <label class="p-field"
          >主管<BaseSelect
            v-model:value="supervisor"
            @update:value="ui.dirty = true"
            :options="[
              { value: '', label: '选择有资格的成员' },
              ...options.supervisors.map((person) => ({ value: person, label: person })),
            ]"
        /></label>
        <p class="p-muted">主管绑定已授权的助手版本并验收试岗结果后，管理员可以确认上岗。</p>
        <div class="p-actions">
          <Btn :why="busy && '正在提交，请稍后再关闭'" @click="clear">取消</Btn>
          <Btn
            type="primary"
            :why="wait || ((!draftId || !title || !supervisor) && '请填写岗位名称、工号并选择主管')"
            @click="
              commit(
                'create',
                { staffId: draftId, title, supervisor, expectedRevision: 0 },
                '已建立试岗档案，请绑定岗位派工。',
              )
            "
            >创建档案</Btn
          >
        </div>
      </section>
      <section v-else-if="employee" class="p-panel p-stack" :key="employee.staffId + generation">
        <header class="p-between">
          <div>
            <h2 class="p-row"><ContactRound class="mark" />{{ employee.title }}</h2>
            <p class="p-muted">工号 {{ employee.staffId }} · 主管 {{ employee.supervisor }}</p>
          </div>
          <span class="p-badge">{{ statuses[employee.state] }}</span>
        </header>
        <div role="status" class="p-row" v-if="alerts.cases || alerts.plans">
          <span v-if="alerts.cases">{{ alerts.cases }} 件事项待跟进</span>
          <Btn
            v-if="alerts.cases && currentTab !== 'cases'"
            :why="wait"
            @click="change(employee.staffId, 'cases')"
            >查看事项</Btn
          >
          <span v-if="alerts.plans">{{ alerts.plans }} 个计划需重新核对</span>
          <Btn
            v-if="alerts.plans && currentTab !== 'plans'"
            :why="wait"
            @click="change(employee.staffId, 'plans')"
            >核对计划</Btn
          >
        </div>
        <nav class="p-tabs" aria-label="岗位工作">
          <Btn
            text
            v-for="tab in tabs"
            :key="tab"
            :why="wait"
            :aria-pressed="tab === currentTab"
            @click="change(employee.staffId, tab)"
            >{{ tabLabels[tab] }}</Btn
          >
        </nav>
        <PlatformCases
          v-if="currentTab === 'cases'"
          :linked-case="linkedCase"
          :employee="employee"
          :manager="manager"
          :wait="wait"
          :commit="commit"
          @profile="change(employee.staffId, 'profile')"
        />
        <PlatformProfile
          v-else-if="currentTab === 'profile'"
          :employee="employee"
          :manager="manager"
          :options="options"
          :wait="wait"
          :commit="commit"
        />
        <PlatformPlans
          v-else-if="currentTab === 'plans'"
          :employee="employee"
          :manager="manager"
          :options="options"
          :wait="wait"
          :commit="commit"
        />
        <PlatformBaseline
          v-else-if="currentTab === 'baseline' && manager && can('budget.baseline')"
          :employee="employee"
          :wait="wait"
          :commit="commit"
        />
        <PlatformMemory
          v-else-if="currentTab === 'memories'"
          :employee="employee"
          :manager="manager"
          :personal="personal"
          :wait="wait"
          :commit="commit"
        />
      </section>
    </div>
  </div>
</template>
<style scoped>
.board {
  display: grid;
  grid-template-columns: minmax(210px, 28%) minmax(0, 1fr);
  align-items: start;
  gap: 18px;
}
:deep(.person) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  text-align: left;
  white-space: normal;
  padding: 12px;
  width: 100%;
  background: #f8f9fc;
  border-radius: 9px;
}
:deep(.person[aria-pressed='true']) {
  background: var(--lav);
  color: var(--accent);
}
.person small,
header p {
  display: block;
  color: var(--soft);
  margin-top: 5px;
}
.mark {
  color: var(--purple);
}
@media (max-width: 945px) {
  .board {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
