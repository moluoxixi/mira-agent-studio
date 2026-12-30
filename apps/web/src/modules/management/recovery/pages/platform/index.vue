<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NTable } from 'naive-ui'
import BaseNumber from '../../../../../components/BaseNumber/index.vue'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, nextTick, onMounted, onScopeDispose, ref } from 'vue'
import { can } from '../../../../../utils/request/platform.ts'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { leave } from '../../../../../router/navigation.ts'
import { moment, pendingReason, protectChanges, useSubmission } from '../../../governance/public.ts'
import { clean, createHold, previewCleanup, recoveryStatus, releaseHold, savePolicy } from '../../client.ts'

type Status = Awaited<ReturnType<typeof recoveryStatus>>
type Policy = Status['policies'][number]
const { run, busy, error, success } = useOperation()
const submit = useSubmission()
const data = ref<Status>()
const draft = ref<Policy>()
const previewTitle = ref<HTMLElement>()
const preview = ref<Awaited<ReturnType<typeof previewCleanup>> & { category: string }>()
const receipt = ref<Awaited<ReturnType<typeof clean>>>()
const category = ref('attachments')
const reason = ref('dispute')
const reasonField = ref<{ focus(): void }>()
const objectId = ref('')
const names: Record<string, string> = {
  chats: '对话',
  attachments: '附件',
  memories: '记忆',
  knowledge: '知识',
  documents: '业务单据',
  samples: '复测样例',
  receipts: '回执',
}
const reasons: Record<string, string> = {
  dispute: '争议处理',
  billing: '对账',
  investigation: '调查',
  legal: '法律保全',
}
const skipped = {
  hold: '保全中',
  pending: '处理结果未定',
  evidence: '关联业务依据',
  shared: '其他记录仍在引用',
}
const now = ref(Date.now())
const timer = setInterval(() => {
  now.value = Date.now()
}, 1000)
onScopeDispose(() => clearInterval(timer))
const unavailable = computed(
  () =>
    (busy.value && pendingReason) ||
    (!data.value?.ready && '独立见证尚未就绪。请联系运维核对保全和备份凭据，再刷新状态。'),
)
const locked = computed(() => unavailable.value || (!!draft.value && '请先保存或取消当前规则。'))
const holdReason = computed(
  () =>
    locked.value ||
    (!objectId.value && '请先填写对象编号。') ||
    (!reason.value && '请选择本次保全原因。') ||
    (data.value?.holds.some(
      (item) =>
        item.category === category.value && item.objectId === objectId.value && item.reason === reason.value,
    ) &&
      '此原因的保全已生效。请另选原因，或先解除原保全。'),
)
protectChanges(() => !!draft.value || !!objectId.value)
async function load() {
  preview.value = undefined
  draft.value = undefined
  data.value = await recoveryStatus()
}
async function loadMore() {
  const current = data.value
  if (!current?.more) return
  const page = await recoveryStatus(current.holds.at(-1))
  current.holds.push(...page.holds)
  current.more = page.more
}
function edit(rule: Policy) {
  draft.value = { ...rule }
  preview.value = undefined
}
function chooseObject(value: string) {
  if (!preview.value) return
  category.value = preview.value.category
  objectId.value = value
}
function save() {
  const rule = draft.value
  if (!rule) return
  if (
    rule.automatic &&
    !window.confirm('启用后，系统将从 24 小时后开始每天检查并清理符合条件的过期记录。确认开启？')
  )
    return
  void run(async () => {
    await submit(savePolicy, {
      category: rule.category,
      days: rule.days,
      automatic: rule.automatic,
      expectedRevision: rule.revision,
    })
    await load()
  }, '保留规则已更新。')
}
function addReason(item: Status['holds'][number]) {
  if (locked.value || objectId.value) return
  category.value = item.category
  objectId.value = item.objectId
  reason.value = ''
  reasonField.value?.focus()
}
function hold() {
  if (holdReason.value) return
  void run(async () => {
    await submit(createHold, { category: category.value, objectId: objectId.value, reason: reason.value })
    objectId.value = ''
    await load()
  }, '保全已登记，在解除前该对象会跳过清理。')
}
function release(item: Status['holds'][number]) {
  const reason = reasons[item.reason]
  if (
    !window.confirm(
      `确认解除 ${item.objectId} 的「${reason}」？其他保全仍然有效。若无其他保全，到期后可能被清理。`,
    )
  )
    return
  void run(async () => {
    await submit(releaseHold, { holdId: item.holdId, expectedRevision: item.revision })
    await load()
  }, '已解除指定保全，其他保全继续有效。')
}
function inspect(key: string) {
  void run(async () => {
    receipt.value = undefined
    preview.value = undefined
    preview.value = { ...(await submit(previewCleanup, { category: key })), category: key }
    await nextTick()
    previewTitle.value?.focus()
  })
}
function remove() {
  const plan = preview.value
  if (
    locked.value ||
    objectId.value ||
    !plan ||
    !plan.eligible ||
    !window.confirm(
      '永久删除当前预览内的 ' + plan.eligible + ' 项' + names[plan.category] + '？该操作无法撤销。',
    )
  )
    return
  void run(async () => {
    receipt.value = await submit(clean, { previewId: plan.previewId, digest: plan.digest })
    await load()
  })
}
onMounted(() => run(load))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>保留与恢复</h1>
        <p>按数据类型管理期限。受保全、仍被引用或涉及未决业务的数据会跳过清理。</p>
      </div>
      <Btn :why="busy && pendingReason" @click="leave() && run(load)">刷新状态</Btn>
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <p v-if="success" class="p-success" role="status">{{ success }}</p>
    <p v-if="receipt" class="p-success" role="status">
      本机已清理 {{ receipt.removed }} 项 · 记录 {{ receipt.workId }}。外部副本需单独核对。
    </p>
    <template v-if="data">
      <section class="p-panel p-stack">
        <div class="p-between">
          <h2>恢复检查</h2>
          <span class="p-badge">{{ data.ready ? '写入见证已核对' : '待核对独立见证' }}</span>
        </div>
        <div class="p-row">
          <span>恢复点 {{ data.recoveryPoint }}</span
          ><span>写入代次 {{ data.writerEpoch }}</span>
          <span>恢复日志{{ data.journal ? '已配置' : '未配置' }}</span>
        </div>
        <p class="p-muted">实际恢复由运维人员在隔离环境中操作，需要单独核对备份、增量记录和写入权限。</p>
      </section>
      <section class="p-panel p-stack">
        <h2>保留规则</h2>
        <form v-if="draft" class="p-stack" @submit.prevent="save">
          <label class="p-field"
            >{{ names[draft.category] }}保留天数<BaseNumber
              v-model="draft.days"
              :min="1"
              :max="3650"
              required
          /></label>
          <NCheckbox v-if="can('recovery.cleanup') || draft.automatic" v-model:checked="draft.automatic"
            >每天自动检查并清理</NCheckbox
          >
          <div class="p-actions">
            <Btn :why="busy && pendingReason" @click="draft = undefined">取消</Btn>
            <Btn
              type="primary"
              attr-type="submit"
              :why="
                unavailable ||
                (draft.automatic && !can('recovery.cleanup') && '请关闭自动清理，或由有清理权限的人员保存。')
              "
              >保存规则</Btn
            >
          </div>
        </form>
        <div class="p-table">
          <NTable>
            <thead>
              <tr>
                <th>类型</th>
                <th>保留期限</th>
                <th>自动清理</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="rule in data.policies" :key="rule.category">
                <td>{{ names[rule.category] }}</td>
                <td>{{ rule.days }} 天</td>
                <td>{{ rule.automatic ? '已开启' : '关闭' }}</td>
                <td>
                  <div class="p-row">
                    <Btn v-if="can('recovery.policy')" :why="locked" @click="edit(rule)">编辑</Btn>
                    <Btn v-if="can('recovery.preview')" :why="locked" @click="inspect(rule.category)"
                      >预览清理</Btn
                    >
                  </div>
                </td>
              </tr>
            </tbody>
          </NTable>
        </div>
      </section>
      <section v-if="preview" class="p-panel p-stack">
        <h2 ref="previewTitle" tabindex="-1">
          {{ names[preview.category] }} · 可清理 {{ preview.eligible }} 项，跳过 {{ preview.skipped }} 项
        </h2>
        <div class="p-row">
          <template v-for="(count, key) in preview.reasons" :key="key"
            ><span v-if="count">{{ skipped[key] }} {{ count }}</span></template
          >
        </div>
        <p class="p-muted">有效至 {{ moment(preview.expiresAt) }}。实际清理前会再次核对引用与保全情况。</p>
        <div v-if="can('recovery.cleanup')" class="p-actions">
          <Btn
            type="error"
            ghost
            :why="
              locked ||
              (!!objectId && '请先登记保全，或清空保全对象编号后再继续。') ||
              (preview.expiresAt <= now && '预览已过期，请重新生成。') ||
              (!preview.eligible && '没有符合条件的记录，请在保留期限届满后重新预览。')
            "
            @click="remove"
            >永久清理</Btn
          >
        </div>
      </section>
      <section class="p-panel p-stack">
        <h2>保全清单</h2>
        <form v-if="can('recovery.hold')" class="p-stack" @submit.prevent="hold">
          <label v-if="preview?.candidates.length && preview.expiresAt > now" class="p-field">
            从本次预览选择{{ names[preview.category] }}对象（最多列出 50 项）
            <BaseSelect
              :value="category === preview.category ? objectId : ''"
              @update:value="chooseObject"
              :options="[
                { value: '', label: '手动填写对象编号' },
                ...preview.candidates.map((row) => ({ value: row.objectId, label: row.objectId })),
              ]"
            />
          </label>
          <div class="p-form">
            <label class="p-field">对象类型<BaseSelect v-model:value="category" :options="names" /></label>
            <label class="p-field"
              >对象编号<TrimInput
                v-model="objectId"
                placeholder="填写需保全的对象编号"
                :input-props="{ required: true }"
            /></label>
            <label class="p-field"
              >保全原因<BaseSelect
                ref="reasonField"
                v-model:value="reason"
                required
                :options="[
                  { value: '', label: '请选择原因' },
                  ...Object.entries(reasons).map(([key, label]) => ({ value: key, label })),
                ]"
            /></label>
          </div>
          <div class="p-actions">
            <Btn attr-type="submit" type="primary" :why="holdReason">登记保全</Btn>
          </div>
        </form>
        <div v-for="item in data.holds" :key="item.holdId" class="p-between">
          <span>{{ names[item.category] }} · {{ item.objectId }} · {{ reasons[item.reason] }}</span>
          <div class="p-actions">
            <Btn
              v-if="can('recovery.hold')"
              :why="locked || (!!objectId && '请先登记当前保全，或清空对象编号。')"
              @click="addReason(item)"
              >追加保全</Btn
            >
            <Btn v-if="can('recovery.release')" type="error" ghost :why="locked" @click="release(item)"
              >解除此项</Btn
            >
          </div>
        </div>
        <p v-if="!data.holds.length" class="p-muted">没有生效中的保全。</p>
        <Btn v-if="data.more" :why="busy && pendingReason" @click="run(loadMore)">加载更多保全</Btn>
      </section>
    </template>
  </div>
</template>
