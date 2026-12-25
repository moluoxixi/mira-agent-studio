<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { PolicyLibrary } from '@mira/domain/knowledge'
import type { DocumentMeta, Excerpt } from '@mira/contracts/knowledge'
import {
  editionStatus,
  policyMinute,
  type PolicyBoard,
  type PolicyMutation,
  type PolicyPassage,
  type PolicyVerification,
} from '@mira/domain/policy-doc'
import type { PolicyEdition } from '@mira/contracts/policies'
import { admin } from '../../../../../permissions/access'
import { requestPolicyDoc } from '../../api'
import { attempt, ui } from '../../../../../composables/useUi'
import { team, state } from '../../../../../composables/useSession'
import { dateTime } from '../../../../../utils/time'
import { current } from '../../../../../router/navigation'
import Modal from '../../../../../components/Modal/index.vue'
import PolicyDocEvidence from '../PolicyDocEvidence/index.vue'
const props = defineProps<{ library: PolicyLibrary; board: PolicyBoard; mutate: PolicyMutation }>()
const selected = ref(props.library.documents?.[0]?.id || '')
watch(
  current,
  () => {
    const doc = current.value.split('/')[3]
    if (doc && props.library.documents?.some((d) => d.id === doc)) selected.value = doc
  },
  { immediate: true },
)
const doc = computed(() => props.library.documents?.find((d) => d.id === selected.value))
const policy = computed(() => props.board.policies.find((p) => p.doc === selected.value))
const me = computed(() => state.value.me.id)
const humans = computed(() => team.value.members.filter((m) => !m.digital))
const nameOf = (id: string) => humans.value.find((m) => m.id === id)?.name || '已离开'
const question = ref(''),
  answer = ref(''),
  time = ref(policyMinute(Date.now()))
const result = ref<PolicyVerification>(),
  past = ref<Excerpt[]>()
const agreement = ref(false),
  note = ref('')
const busy = computed(() => (ui.pending ? '正在核对，请稍候再操作' : ''))
const blocked = computed(() =>
  !props.library.enabled || !props.library.allowed.length
    ? '请先在管理授权中启用检索'
    : !['search', 'read'].includes(props.library.knowledgeAccess || '')
      ? '请联系管理员授予检索权限'
      : '',
)
const selectedRule = computed(() =>
  policy.value?.editions.find((e) => e.v === doc.value?.v && (!e.decision || e.decision === 'approved')),
)
const draftable = computed(
  () => !props.library.sourceState && (admin.value || me.value === policy.value?.owner),
)
const passage = ref<PolicyPassage>()
const edition = ref<PolicyEdition>()
const reviewing = ref(false)
const owner = ref(''),
  approver = ref(''),
  topic = ref(''),
  scope = ref(''),
  from = ref(''),
  until = ref('')
const part = ref(1),
  sentence = ref(1),
  reason = ref('missing'),
  record = ref('')
const writing = computed(() => !edition.value)
const canDecide = computed(
  () =>
    edition.value &&
    !edition.value.decision &&
    edition.value.approver === me.value &&
    edition.value.v === doc.value?.v,
)
const canWithdraw = computed(
  () =>
    edition.value &&
    !edition.value.decision &&
    (admin.value || edition.value.owner === me.value || edition.value.submittedBy === me.value) &&
    edition.value.v === doc.value?.v,
)
const canRetire = computed(
  () =>
    !props.library.sourceState &&
    policy.value &&
    edition.value &&
    (admin.value || edition.value.approver === me.value) &&
    editionStatus(policy.value, edition.value) === '现行',
)
const canSubmit = computed(() => {
  if (busy.value) return busy.value
  if (!passage.value || passage.value.part !== part.value || !passage.value.lines[sentence.value - 1])
    return '请输入有效段号并读取原文，再选择条款'
  if (!owner.value || !approver.value || approver.value === owner.value || approver.value === me.value)
    return '请先为另一位真人成员授予原文权限，并选择独立审批人'
  if (!topic.value.trim() || !scope.value.trim()) return '请填写主题和适用范围'
  if (!from.value || !until.value || Date.parse(until.value) <= Math.max(Date.parse(from.value), Date.now()))
    return '请设置晚于生效时间和当前时间的失效时间'
  if (admin.value && !props.library.policy?.custody && !record.value.trim())
    return '请先登记独立保管的批准编号'
  return ''
})
watch([question, answer, time], () => {
  result.value = undefined
  past.value = undefined
})
function call<T>(input: Record<string, unknown>) {
  return attempt(() => requestPolicyDoc<T>({ team: team.value.id, id: props.library.id, ...input }))
}
async function verify(historical = false) {
  const q = question.value,
    a = answer.value,
    at = time.value
  result.value = undefined
  past.value = undefined
  if (historical) {
    const res = await call<{ hits: Excerpt[] }>({ op: 'asOf', question: q, time: Date.parse(at) })
    if (q === question.value && at === time.value) past.value = res?.hits
  } else {
    const res = await call<PolicyVerification>({ op: 'verify', question: q, answer: a })
    if (q === question.value && a === answer.value) result.value = res
  }
}
async function loadPassage(d: DocumentMeta) {
  const n = part.value
  const res = await call<PolicyPassage>({ op: 'passage', doc: d.id, v: d.v, part: n })
  if (!res || d.id !== selected.value || part.value !== n) return
  passage.value = res
  sentence.value = edition.value?.sentence || 1
  reviewing.value = true
}
function open(d: DocumentMeta, e?: PolicyEdition) {
  const last = policy.value?.editions.at(-1)
  passage.value = undefined
  agreement.value = false
  note.value = ''
  edition.value = e
  part.value = e?.part || 1
  owner.value = policy.value?.owner || me.value
  approver.value = policy.value?.approver || ''
  topic.value = last?.topic || ''
  scope.value = last?.scope || ''
  from.value = policyMinute(Date.now())
  until.value = policyMinute(Date.now() + 365 * 86400000)
  void loadPassage(d)
}
async function process(op: string) {
  const d = doc.value
  if (!d) return
  const current = props.library
  const ok = await props.mutate(
    {
      op,
      doc: d.id,
      v: d.v,
      revision: current.policy?.revision ?? current.knowledgeRevision,
      at: current.at,
      submitted: edition.value?.submitted,
      owner: owner.value,
      approver: approver.value,
      scope: scope.value,
      topic: topic.value,
      part: part.value,
      sentence: sentence.value,
      from: Date.parse(from.value),
      until: Date.parse(until.value),
      reason: op === 'reject' || op === 'retire' ? note.value : reason.value,
      record: record.value,
      confirmed: agreement.value,
    },
    op === 'submit' ? '制度已提交给审批人' : '制度处理结果已保存',
  )
  if (ok) reviewing.value = false
}
</script>
<template>
  <section class="web-card stack">
    <h3>核对一条回答</h3>
    <p class="hint">用经批准的条款核对金额、适用范围和期间。原句未明确支持的推断须人工复核。</p>
    <label class="field"
      ><span>业务问题</span
      ><input v-model="question" maxlength="5000" placeholder="例如，上海住宿每日上限是多少？"
    /></label>
    <label class="field"
      ><span>待核对的回答</span
      ><textarea v-model="answer" rows="2" maxlength="10000" placeholder="请输入一条含完整条件的结论" />
    </label>
    <div class="row wrap">
      <Btn
        class="primary sm"
        :why="busy || blocked || (!question.trim() || !answer.trim() ? '请填写问题和待核对的回答' : '')"
        @click="verify()"
        >按现行制度核验</Btn
      >
      <span class="hint">不调用模型，问题和回答不进入待办。</span>
    </div>
    <PolicyDocEvidence v-if="result" :result="result" />
    <div class="policy-item stack small" v-if="library.knowledgeAccess === 'read'">
      <div class="row wrap">
        <label class="field grow"
          ><span>历史查阅时点（当地时间）</span><input type="datetime-local" v-model="time"
        /></label>
        <Btn
          class="secondary sm"
          :why="
            busy ||
            blocked ||
            (!question.trim()
              ? '请先输入业务问题'
              : !time || Date.parse(time) > Date.now()
                ? '请选择当前或过去的时间'
                : '')
          "
          @click="verify(true)"
          >查询当时依据</Btn
        >
      </div>
      <p class="hint" v-if="past && !past.length">该时点未找到适用的已批准版本。</p>
      <div v-for="h of past" class="stack small" :key="h.name">
        <strong>{{ h.name }}</strong>
        <p class="hint">当时依据，仅供查阅。重新办理时须复核现行制度。</p>
        <pre>{{ h.text }}</pre>
      </div>
    </div>
  </section>
  <section v-if="doc" class="web-card stack">
    <h3>文档与生效版本</h3>
    <label class="field"
      ><span>选择文档</span>
      <select v-model="selected">
        <option v-for="d of library.documents" :key="d.id" :value="d.id">{{ d.name }} · v{{ d.v }}</option>
      </select>
    </label>
    <p v-if="policy?.owner" class="hint">
      知识负责人 {{ nameOf(policy.owner) }} · 审批人
      {{ policy.approver ? nameOf(policy.approver) : '待指定' }}
    </p>
    <div v-if="draftable && !selectedRule" class="row wrap">
      <p class="hint grow">
        {{
          policy
            ? '最新版本尚未通过审核，生效前仍按原制度执行。'
            : '普通资料不作为正式依据。送审后按批准版本和生效时间检索。'
        }}
      </p>
      <Btn class="secondary sm" :why="busy || blocked" @click="open(doc)">送审 v{{ doc.v }}</Btn>
    </div>
    <p v-if="!policy?.editions.length" class="hint">尚无审批记录。</p>
    <template v-if="policy">
      <div v-for="e in policy.editions.slice().reverse()" :key="e.submitted" class="policy-item stack small">
        <div class="row wrap">
          <strong class="grow">v{{ e.v }} · {{ e.scope }} · {{ e.topic }}</strong>
          <b :class="{ success: editionStatus(policy, e) === '现行' }">{{ editionStatus(policy, e) }}</b>
          <Btn class="text-btn" :why="busy || blocked" @click="open(e.meta, e)">{{
            e.approver === me && !e.decision ? '核对并审批' : '查看条款'
          }}</Btn>
        </div>
        <p class="hint">
          {{ dateTime(e.decision === 'approved' ? Math.max(e.from, e.decided || 0) : e.from) }} 至
          {{ dateTime(e.until) }} · 第 {{ e.part }} 段第 {{ e.sentence }} 句
        </p>
        <p class="hint" v-if="e.reason">{{ e.endedBy ? '提前停止原因' : '处理说明' }} · {{ e.reason }}</p>
      </div>
    </template>
  </section>
  <Modal
    v-if="reviewing && doc"
    :width="680"
    :title="writing ? '提交制度审批' : '核对制度条款'"
    :exit="() => (reviewing = false)"
  >
    <div class="stack">
      <strong>{{ passage?.meta.name }} v{{ passage?.meta.v }}</strong>
      <div class="row wrap" v-if="writing">
        <label class="field grow"
          ><span>原文段号（共 {{ doc.chunks }} 段）</span
          ><input v-model.number="part" type="number" min="1" :max="doc.chunks"
        /></label>
        <Btn
          class="secondary sm"
          :why="busy || (!Number.isInteger(part) || part < 1 || part > doc.chunks ? '请输入有效段号' : '')"
          @click="loadPassage(doc)"
          >读取该段</Btn
        >
      </div>
      <div class="preview-text">
        <p v-for="(line, i) in passage?.lines" :key="i">
          <mark v-if="sentence === i + 1">{{ i + 1 }}. {{ line }}</mark
          ><template v-else>{{ i + 1 }}. {{ line }}</template>
        </p>
      </div>
      <template v-if="writing">
        <label class="field"
          ><span>核验依据（每份制度文档指定一条主条款）</span>
          <select v-model="sentence">
            <option v-for="(line, i) in passage?.lines" :value="i + 1" :key="i">
              第 {{ i + 1 }} 句 · {{ line.slice(0, 32) }}
            </option>
          </select>
        </label>
        <div class="policy-grid">
          <label class="field"
            ><span>主题（原文中的词）</span><input v-model="topic" maxlength="48" placeholder="例如，住宿"
          /></label>
          <label class="field"
            ><span>适用范围</span><input v-model="scope" maxlength="48" placeholder="例如，上海或全团队"
          /></label>
          <template v-if="admin">
            <label class="field"
              ><span>知识负责人</span
              ><select v-model="owner">
                <option v-for="m of humans" :value="m.id" :key="m.id">{{ m.name }}</option>
              </select></label
            >
            <label class="field"
              ><span>独立审批人</span
              ><select v-model="approver">
                <option value="">选择可查看原文的成员</option>
                <option
                  v-for="m of humans.filter((m) => m.id !== owner && m.id !== me)"
                  :value="m.id"
                  :key="m.id"
                >
                  {{ m.name }}
                </option>
              </select></label
            >
          </template>
          <label class="field"><span>生效时间</span><input type="datetime-local" v-model="from" /></label>
          <label class="field"><span>失效时间</span><input type="datetime-local" v-model="until" /></label>
          <template v-if="admin && !library.policy?.custody">
            <label class="field"
              ><span>自建原因</span
              ><select v-model="reason">
                <option value="missing">原库缺少资料</option>
                <option value="unavailable">原库长期无法满足</option>
              </select></label
            >
            <label class="field"
              ><span>独立保管批准编号</span
              ><input v-model="record" maxlength="80" placeholder="只填编号，请勿填写凭据"
            /></label>
          </template>
        </div>
        <p class="hint">时间以当前设备时区显示，审批通过前不会生效。新版失效后不会自动恢复旧版。</p>
      </template>
      <template v-else-if="edition">
        <p>
          {{ edition.scope }} · {{ edition.topic }} · 第 {{ edition.part }} 段第 {{ edition.sentence }} 句
        </p>
        <p class="hint">{{ dateTime(edition.from) }} 至 {{ dateTime(edition.until) }}</p>
        <template v-if="canDecide">
          <label class="policy-agree row"
            ><input
              type="checkbox"
              v-model="agreement"
            />已核对原文、条件、有效期和适用范围，确认此版可作为正式依据</label
          >
          <label class="field"
            ><span>驳回原因（驳回时必填）</span><textarea rows="2" maxlength="160" v-model="note" />
          </label>
        </template>
        <template v-if="canRetire">
          <label class="field"
            ><span>提前停止适用的原因（仅停用时填写）</span
            ><textarea rows="2" maxlength="160" v-model="note" />
          </label>
          <label class="row policy-agree"
            ><input
              type="checkbox"
              v-model="agreement"
            />确认立即停止本版适用，关联记忆和在途任务需复核，原版不会自动恢复</label
          >
        </template>
      </template>
    </div>
    <template #footer>
      <button class="secondary" @click="reviewing = false">关闭</button>
      <Btn v-if="writing" class="primary" :why="canSubmit" @click="process('submit')">提交审批</Btn>
      <Btn v-if="canWithdraw" class="secondary" :why="busy" @click="process('withdraw')">撤回申请</Btn>
      <Btn
        v-if="canRetire"
        class="secondary danger-text"
        :why="busy || (!agreement || !note.trim() ? '请填写停用原因并勾选确认后再停止适用' : '')"
        @click="process('retire')"
        >停止适用</Btn
      >
      <template v-if="canDecide">
        <Btn
          class="secondary danger-text"
          :why="busy || (!note.trim() ? '填写驳回原因后可驳回' : '')"
          @click="process('reject')"
          >驳回</Btn
        >
        <Btn
          class="primary"
          :why="busy || (!agreement ? '完成核对并勾选确认后可批准' : '')"
          @click="process('approve')"
          >批准生效</Btn
        >
      </template>
    </template>
  </Modal>
</template>
