<script setup lang="ts">
import { NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onScopeDispose, ref, watch } from 'vue'
import type { DraftContent } from '@mira/contracts/agent-studio'
import type { AgentBrief } from '@mira/contracts/agent-brief'
import { can, principal } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { useUnsaved } from '../../../../../composables/useUi'
import { listPeople } from '../../../../settings/team/public'
import { answerBrief, limitLabel } from '../../studio'

const props = defineProps<{ draft: DraftContent; reason: string | false }>()
const brief = defineModel<AgentBrief>({ required: true })
const summary = computed(() => {
  const { config } = props.draft
  const result: { label: string; details: string; pending?: boolean }[] = []
  if (config.soul)
    result.push({
      label: '已选　Soul 角色',
      details: config.soul.id + ' · 第 ' + config.soul.version + ' 版。再次生成保留手写角色。',
    })
  else if (config.prompt)
    result.push({
      label: '已填　角色指令',
      details: config.prompt.length > 120 ? config.prompt.slice(0, 120) + '…' : config.prompt,
    })
  else
    result.push({
      label: '待确认　角色',
      details: '填写角色指令或选择当前有权使用的 Soul 版本。',
      pending: true,
    })
  for (const item of config.tools)
    result.push({
      label: '已选　' + limitLabel(item.policy.action),
      details:
        item.serviceId +
        ' / ' +
        item.name +
        ' · 工具第 ' +
        item.toolVersion +
        ' 版 · ' +
        item.fields.join('、'),
    })
  for (const item of config.skills ?? [])
    result.push({
      label: '已选　' + item.id,
      details: '技能第 ' + item.version + ' 版，请核对所需的数据与业务规则。',
    })
  for (const item of config.collaborators ?? [])
    result.push({
      label: '协作　' + item.agentId,
      details: '第 ' + item.version + ' 版 · ' + (item.required ? '必须完成' : '可选') + ' · 只允许只读工具',
    })
  if (!config.tools.length && !config.skills?.length)
    result.push({
      label: '未选　外部能力',
      details: '只润色文字可留空。需核对数据时，请展开上方建议匹配能力。',
    })
  if (brief.value.questions.length)
    result.push({
      label: '待确认　' + brief.value.questions.length + ' 项',
      details: brief.value.questions.join('　'),
      pending: true,
    })
  if (brief.value.forbidden)
    result.push({
      label: '限制　' + brief.value.forbidden,
      details: '原稿与协作助手均不可使用' + brief.value.restrictions.map(limitLabel).join('、') + '。',
    })
  return result
})
const replies = ref<Record<string, string>>(Object.create(null))
const { busy, run, error } = useOperation()
type People = Awaited<ReturnType<typeof listPeople>>
const page = ref<People>()
const waiting = computed(() => busy.value && '正在核对当前空间的成员，请稍候')
const allowed = computed(() => can('spaces.members') && !!principal.value?.space)
let generation = 0
function invalidate() {
  page.value = undefined
  generation++
}
watch(principal, invalidate, { flush: 'sync' })
onScopeDispose(invalidate)
function load(more = false) {
  const space = principal.value?.space
  if (!allowed.value || !space) return
  const ticket = ++generation
  const after = more ? page.value?.next : undefined
  page.value = undefined
  return run(async () => {
    const rows = await listPeople(space, after)
    if (ticket === generation && allowed.value && principal.value?.space === space) page.value = rows
  })
}
function select(actor: string) {
  const member = page.value?.items.find((row) => row.actor === actor)
  if (!member || !allowed.value) return
  brief.value.recipient = { actor: member.actor, epoch: member.epoch }
  invalidate()
}
function resolve(question: string) {
  if (answerBrief(brief.value, question, replies.value[question] ?? '')) delete replies.value[question]
}
useUnsaved(() => brief.value.questions.some((q) => !!replies.value[q]))
</script>
<template>
  <section class="p-panel p-stack brief">
    <div class="p-between">
      <h2>核对助手建议</h2>
      <span class="p-badge">仅手动运行</span>
    </div>
    <p class="p-muted">
      {{ principal?.space }} 空间 · 仅作者可编辑 · 创建号 <code>{{ brief.source.creationId }}</code> · 第
      {{ brief.source.batch }} 批
    </p>
    <div class="review">
      <strong>{{ draft.title || '本次任务' }}</strong><strong>还要确认什么</strong>
      <template v-for="(item, index) in summary" :key="index">
        <span :class="{ pending: item.pending }">{{ item.label }}</span><span>{{ item.details }}</span>
      </template>
    </div>
    <p v-if="reason" class="next" role="status">
      送审前请核对。{{ reason.replace(/。$/, '') }}。已选内容可以保留。
    </p>
    <h2>交付与限制</h2>
    <div v-if="brief.schedule === 'pending'" class="p-stack">
      <p role="status">尚未配置定时调度。保存后不会每日执行，也不会自动发送。</p>
      <Btn @click="brief.schedule = 'manual'">接受手动运行</Btn>
    </div>
    <p v-else class="p-muted">不会自动执行或外发。预期读者只用于核对内容，不会收到消息或授权。</p>
    <div class="p-row">
      <strong>预期读者</strong>
      <span>{{ brief.recipient?.actor || '未指定' }}</span>
      <Btn v-if="allowed" :why="waiting" @click="load()">从空间选择</Btn>
      <Btn v-if="brief.recipient" @click="delete brief.recipient">移除读者</Btn>
    </div>
    <div v-if="page && allowed" class="p-row">
      <label class="p-field"
        >当前空间成员
        <BaseSelect
          value=""
          @update:value="select($event)"
          :options="[
            { value: '', label: '请选择读者' },
            ...page.items.map((row) => ({ value: row.actor, label: row.actor })),
          ]"
        />
      </label>
      <Btn v-if="page.next" :why="waiting" @click="load(true)">下一页</Btn>
      <Btn @click="invalidate">收起成员</Btn>
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <label class="p-field"
      >交付说明<NInput
        type="textarea"
        v-model:value="brief.instructions"
        :rows="3"
        maxlength="2000"
        placeholder="列出结果需要覆盖的内容、范围和表达方式"
      />
    </label>
    <div v-for="q in brief.questions" :key="q" class="p-row">
      <label class="p-field"
        >待确认 · {{ q }}<NInput v-model:value="replies[q]" maxlength="500" placeholder="填写已核对的口径"
      /></label>
      <Btn
        :why="
          !replies[q]?.trim()
            ? '填写核对结果后可加入交付说明'
            : brief.instructions.length + q.length + replies[q].trim().length + 2 > 2000
              ? '请精简交付说明和答案，合并后最多 2000 字'
              : false
        "
        @click="resolve(q)"
      >
        确认并加入说明
      </Btn>
    </div>
  </section>
</template>
<style scoped>
.brief {
  overflow-wrap: anywhere;
}
.review {
  display: grid;
  grid-template-columns: minmax(0, 0.9fr) minmax(0, 1.7fr);
  gap: 8px 16px;
  border-top: 1px solid var(--line);
  padding-top: 16px;
}
.review strong {
  color: #15627c;
  padding-bottom: 4px;
}
.review strong:nth-child(2) {
  color: #0a715c;
}
.review span {
  display: flex;
  align-items: center;
  padding: 11px 14px;
  border-radius: 8px;
  background: #f6f8fc;
  white-space: pre-wrap;
  line-height: 1.5;
}
.review span:nth-child(3) {
  background: #e7f3fa;
  color: #15627c;
  font-weight: 600;
}
.review span:nth-child(4) {
  background: #e0f5ee;
  color: #0a715c;
}
.review .pending {
  background: #fff5e5;
  color: #805207;
}
.next {
  padding: 11px 14px;
  border-left: 3px solid var(--accent);
  background: #f5f4ff;
}
@media (max-width: 700px) {
  .review {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }
  .review strong:nth-child(2) {
    display: none;
  }
  .review span:nth-child(odd) {
    font-weight: 600;
    margin-top: 8px;
    border-radius: 8px 8px 0 0;
    padding: 9px 11px 5px;
  }
  .review span:nth-child(even) {
    border-radius: 0 0 8px 8px;
    padding: 5px 11px 9px;
  }
}
</style>
