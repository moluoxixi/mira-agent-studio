<script setup lang="ts">
import { computed, ref } from 'vue'
import { requestPolicyDoc } from '../../api'
import { attempt, ui } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { team } from '../../../../../composables/useSession'
import { go } from '../../../../../router/navigation'
import {
  issueLabels,
  policyMinute,
  type MemoryReviewRow,
  type PolicyBoard,
  type PolicyIssue,
  type PolicyMutation,
  type PolicyPassage,
} from '@mira/domain/policy-doc'
import type { Origin } from '@mira/contracts/knowledge'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ board: PolicyBoard; mutate: PolicyMutation }>()
const current = ref<MemoryReviewRow>(),
  issue = ref<PolicyIssue>()
const result = ref(''),
  note = ref(''),
  until = ref(''),
  agreed = ref(false),
  discard = ref(false)
const lines = ref<PolicyPassage[]>([])
const busy = computed(() => (ui.pending ? '正在处理，请稍候再操作' : ''))
const who = (id?: string) => team.value.members.find((m) => m.id === id)?.name || '原成员'
const source = (o: Origin) =>
  [
    team.value.services.find((s) => s.id === o.library)?.name || '授权资料',
    o.topic,
    o.scope,
    o.version ? 'v' + o.version : '',
    o.part ? '第 ' + o.part + ' 段' : '',
  ]
    .filter(Boolean)
    .join(' · ')
const why = computed(
  () =>
    busy.value ||
    (!note.value.trim()
      ? '请填写复核后的记忆'
      : !until.value || Date.parse(until.value) <= Date.now()
        ? '请设置将来的复核时间'
        : !agreed.value
          ? '请先核实原文与记忆后勾选确认'
          : ''),
)
const rows = computed(() =>
  props.board.memories
    .slice()
    .sort((a, b) => Number(!!b.reason) - Number(!!a.reason) || a.reviewBy - b.reviewBy),
)
const approvals = computed(() => props.board.todos.filter((t) => t.route.includes('/review/')))
function select(i: PolicyIssue) {
  issue.value = i
  result.value = ''
}
async function review(m: MemoryReviewRow, remove = false) {
  lines.value = []
  if (!remove && m.replacements.length) {
    const latest = await attempt(() =>
      Promise.all(
        m.replacements.map((o) =>
          requestPolicyDoc<PolicyPassage>({
            team: team.value.id,
            op: 'passage',
            id: o.library,
            doc: o.doc,
            v: o.version,
            part: Number(o.part || 1),
          }),
        ),
      ),
    )
    if (!latest) return
    lines.value = latest
  }
  current.value = m
  until.value = policyMinute(Date.now() + 90 * 86400000)
  discard.value = remove
  note.value = m.text
  agreed.value = false
}
function submit() {
  const m = current.value
  if (!m) return
  return props.mutate(
    {
      op: discard.value ? 'discardMemory' : 'reviewMemory',
      id: m.id,
      staff: m.staff,
      lane: m.lane,
      rev: m.rev,
      confirmed: agreed.value,
      reviewBy: Date.parse(until.value),
      replacements: m.replacements,
      text: note.value,
    },
    discard.value ? '旧记忆已移除' : '复核完成，确认人和版本已记录',
  )
}
</script>
<template>
  <section v-if="approvals.length" class="web-card stack">
    <h3>我的制度待办 · {{ approvals.length }}</h3>
    <div v-for="todo of approvals" :key="todo.id" class="policy-item row wrap">
      <div class="grow">
        <strong>{{ todo.title }}</strong>
        <p class="hint">{{ who(todo.owner) }} · {{ dateTime(todo.due) }}</p>
      </div>
      <button class="text-btn" @click="go(todo.route)">{{ todo.action }}</button>
    </div>
  </section>
  <section class="web-card stack">
    <h3>本库问题 · {{ board.issues.filter((i) => !i.resolvedAt).length }} 项待处理</h3>
    <p class="hint">按相同问题归并，仅显示获准的制度主题和处理情况。补录后仍需重新核验。</p>
    <article v-for="i of board.issues" :key="i.id" class="policy-item stack small">
      <div class="row wrap">
        <strong class="grow">{{ issueLabels[i.reason] }} · {{ i.topic }}</strong
        ><span>{{ i.count }} 次</span>
        <Btn v-if="!i.resolvedAt" class="secondary sm" :why="busy" @click="select(i)">登记处理结果</Btn>
      </div>
      <p class="hint">{{ who(i.owner) }} 负责 · 最近 {{ dateTime(i.last) }} · 问题 {{ i.id.slice(0, 8) }}</p>
      <p v-if="i.result">
        {{ i.resolvedAt ? '已处理' : '上次处理' }} · {{ who(i.resolvedBy) }} · {{ i.result }}
      </p>
    </article>
    <p v-if="!board.issues.length" class="hint">暂无需要你处理的问题。</p>
  </section>
  <section class="web-card stack">
    <h3>引用旧版的在途任务 · {{ board.tasks.length }}</h3>
    <p class="hint">仅列出你有权查看的事项。重新发起前，请核对现行制度和授权。</p>
    <div class="policy-item" v-for="job of board.tasks" :key="job.id">
      <strong>{{ job.name }} · {{ job.id }}</strong>
      <p class="hint" v-for="o of job.origins">{{ source(o) }}</p>
    </div>
  </section>
  <section class="web-card stack">
    <h3>长期记忆 · {{ rows.filter((r) => r.reason).length }} 条待复核</h3>
    <p class="hint">这里汇集你可管理的岗位记忆和你自己的个人记忆。到期或换版后停止自动引用。</p>
    <p class="hint" v-if="!rows.length">暂无获准查看的记忆。</p>
    <article class="policy-item stack small" v-for="m of rows" :key="m.id">
      <div class="row wrap">
        <strong class="grow">{{ m.name }} · {{ m.lane === 'post' ? '岗位记忆' : '我的个人记忆' }}</strong>
        <span class="hint" :class="{ 'danger-text': !!m.reason }">{{
          m.reason ? '待复核 · ' + m.reason : '已确认'
        }}</span>
      </div>
      <p>{{ m.text }}</p>
      <p class="hint">
        {{ m.origins.map(source).join('、') || '人工记录' }} · {{ dateTime(m.reviewBy) }} 前复核
      </p>
      <p class="hint" v-if="m.confirmedAt">确认人 {{ who(m.confirmedBy) }} · {{ dateTime(m.confirmedAt) }}</p>
      <p v-if="m.previousOrigins?.length" class="hint">
        上次依据 {{ m.previousOrigins.map(source).join('、') }}
      </p>
      <div class="row wrap">
        <Btn
          class="secondary sm"
          :why="busy || (!m.canConfirm ? '缺少现行依据或原文权限，请联系知识负责人补录或授权' : '')"
          @click="review(m)"
          >复核记忆</Btn
        >
        <Btn class="text-btn danger-text" :why="busy" @click="review(m, true)">移除</Btn>
      </div>
    </article>
  </section>
  <Modal v-if="issue" title="登记知识问题处理结果" :exit="() => (issue = undefined)">
    <div class="stack">
      <p>{{ issue.topic }} · {{ issueLabels[issue.reason] }} · {{ issue.count }} 次</p>
      <label class="field"
        ><span>处理结果</span
        ><textarea
          v-model="result"
          rows="4"
          maxlength="240"
          placeholder="仅记录处理措施，请勿粘贴委托内容和凭据"
        />
      </label>
      <p class="hint">登记后关闭本次待办，再次出现相同问题时重新打开。</p>
    </div>
    <template #footer>
      <button class="secondary" @click="issue = undefined">取消</button>
      <Btn
        class="primary"
        :why="busy || (!result.trim() ? '请填写处理措施后再保存' : '')"
        @click="mutate({ op: 'resolve', issue: issue.id, count: issue.count, result }, '已登记处理结果')"
        >保存并办结</Btn
      >
    </template>
  </Modal>
  <Modal
    v-if="current"
    :title="discard ? '移除记忆' : '复核长期记忆'"
    :exit="() => (current = undefined)"
    :width="600"
  >
    <div class="stack">
      <strong>{{ current.name }} · {{ current.lane === 'post' ? '岗位记忆' : '我的个人记忆' }}</strong>
      <p class="hint">{{ current.origins.map(source).join('、') || '人工记录' }}</p>
      <p v-if="discard">移除后，引用该记忆的待执行任务将停止。此操作不可撤销。</p>
      <p v-if="discard">{{ current.text }}</p>
      <template v-else>
        <div class="stack small" v-for="p of lines" :key="p.meta.id">
          <strong>{{ p.meta.name }} v{{ p.meta.v }} · 第 {{ p.part }} 段</strong>
          <pre class="preview-text">{{ p.quote }}</pre>
        </div>
        <label class="field"
          ><span>复核后的记忆（制度须保留现行原句）</span><textarea rows="4" maxlength="500" v-model="note" />
        </label>
        <label class="field"><span>下次复核期限</span><input type="datetime-local" v-model="until" /></label>
        <label class="row policy-agree"
          ><input type="checkbox" v-model="agreed" />已按现行依据核对，确认本条记忆仅用于上述范围</label
        >
      </template>
    </div>
    <template #footer>
      <button class="secondary" @click="current = undefined">取消</button>
      <Btn class="primary" :why="discard ? busy : why" @click="submit">{{
        discard ? '确认移除' : '确认并保存'
      }}</Btn>
    </template>
  </Modal>
</template>
