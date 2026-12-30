<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NCheckboxGroup, NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, ref, watch } from 'vue'
import { agentFields, type AgentField, type AgentPath } from '@mira/contracts/platform'
import type { AgentVersion } from '@mira/contracts/agent-studio'
import { principal, requestId } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { current } from '../../../../../router/navigation'
import { issueGrant } from '../../client'
import { fieldLabels, purposes, sponsorIssue, targetId, untilIssue } from '../../sharing'

const props = defineProps<{ versions: AgentVersion[]; more: boolean; loading: boolean }>()
const emit = defineEmits<{ sent: []; cancel: []; load: [] }>()
const { busy, run, error } = useOperation()
const [, , agentId, number] = current.value.split('/')
const review = ref('')
watch(
  () => props.versions,
  (items) => {
    if (!items.length) review.value = ''
    if (!review.value && agentId && number)
      review.value = items.find((v) => v.agentId === agentId && String(v.version) === number)?.reviewId ?? ''
  },
  { immediate: true },
)
const selected = computed(() => props.versions.find((row) => row.reviewId === review.value))
const kind = ref<AgentPath['targetKind']>('space'),
  target = ref(''),
  expires = ref('')
const purpose = ref<AgentPath['purpose']>('chat'),
  payer = ref<AgentPath['payer']>()
const sponsorSpace = ref('')
const canDeliver = computed(() => purpose.value === 'chat' && kind.value === 'space')
const fields = ref<AgentField[]>(['text'])
let key = requestId()
watch([review, kind, target, expires, purpose, payer, sponsorSpace, fields], () => {
  key = requestId()
})
watch(canDeliver, (allowed) => {
  if (!allowed) fields.value = fields.value.filter((field) => field !== 'deliver')
})
watch(payer, (method) => {
  if (method !== 'sponsor') sponsorSpace.value = ''
})
const reason = computed(() => {
  if (busy.value) return '正在提交，请稍候'
  if (props.loading) return '正在读取版本，请稍后提交'
  if (!selected.value) return '请选择要授权的发布版本'
  if (!targetId(target.value)) return '请填写有效的接收方编号，可用字母、数字、短线和下划线'
  if (!payer.value) return '请核对费用归属，选择付款方'
  if (payer.value === 'sponsor') {
    const issue = sponsorIssue(sponsorSpace.value, principal.value?.space, kind.value, target.value)
    if (issue) return issue
  }
  return untilIssue(Date.parse(expires.value))
})
function submit() {
  if (reason.value) return
  return run(async () => {
    const version = selected.value
    if (!version || !payer.value) return
    await issueGrant(
      {
        agentId: version.agentId,
        version: version.version,
        targetKind: kind.value,
        target: target.value,
        purpose: purpose.value,
        payer: payer.value,
        ...(payer.value === 'sponsor' ? { sponsorSpace: sponsorSpace.value } : {}),
        fields: fields.value,
        expiresMs: Date.parse(expires.value),
      },
      key,
    )
    emit('sent')
  })
}
</script>
<template>
  <article class="p-panel p-stack">
    <h2>发起授权</h2>
    <p class="p-muted">一份授权只用于一个版本和一种用途。独立审批后，由接收方确认范围并投放。</p>
    <label class="p-field"
      >发布版本
      <BaseSelect
        v-model:value="review"
        :options="[
          { value: '', label: '请选择' },
          ...versions.map((item) => ({
            value: item.reviewId,
            label: item.title + ' · v' + item.version + ' · ' + item.agentId,
          })),
        ]"
      />
    </label>
    <div v-if="more || !versions.length || (agentId && !selected)" class="p-row">
      <span v-if="agentId && !selected" class="p-muted" role="status">{{
        more ? '所选版本尚未列出，请继续加载。' : '当前未找到该有效版本，请重新核对发布状态。'
      }}</span>
      <Btn
        v-if="more || !versions.length"
        :why="busy ? '正在提交，请稍候' : loading && '正在读取版本，请稍候'"
        @click="emit('load')"
        >{{ more ? '加载更多有效版本' : '重新读取有效版本' }}</Btn
      >
    </div>
    <div class="p-form">
      <label class="p-field"
        >接收对象
        <BaseSelect
          v-model:value="kind"
          @update:value="target = ''"
          :options="[
            { value: 'space', label: '业务空间' },
            { value: 'member', label: '个人直授' },
          ]"
        />
      </label>
      <label class="p-field"
        >{{ kind === 'space' ? '空间编号' : '成员编号' }}
        <TrimInput
          v-model="target"
          maxlength="96"
          placeholder="输入接收方编号"
          :input-props="{ autocomplete: 'off' }"
        />
      </label>
      <label class="p-field"
        >用途
        <BaseSelect v-model:value="purpose" :options="purposes" />
      </label>
      <label class="p-field"
        >费用归属
        <BaseSelect
          :value="payer ?? ''"
          @update:value="payer = $event || undefined"
          :options="[
            { value: '', label: '请选择付款方' },
            { value: 'source', label: '提供方付费' },
            { value: 'consumer', label: '使用方付费' },
            { value: 'sponsor', label: '其他空间代付' },
          ]"
        />
      </label>
      <label v-if="payer === 'sponsor'" class="p-field"
        >代付空间编号
        <TrimInput
          v-model="sponsorSpace"
          maxlength="96"
          placeholder="填写第三方空间编号"
          :input-props="{ autocomplete: 'off' }"
        />
      </label>
      <label class="p-field"
        >有效期至<NInput placeholder="" v-model:value="expires" :input-props="{ type: 'datetime-local' }"
      /></label>
    </div>
    <p v-if="payer === 'sponsor'" class="p-muted">
      独立审核通过后，代付空间负责人还需同意承担费用，接收方才能接收。代付不会授予办理或查看内容的权限。
    </p>
    <div class="p-row" role="group" aria-label="授权范围">
      <strong>文字为必选</strong>
      <NCheckboxGroup v-model:value="fields" class="p-row"
        ><NCheckbox
          v-for="field in agentFields.filter((key) => key !== 'text' && (key !== 'deliver' || canDeliver))"
          :key="field"
          :value="field"
          >{{ fieldLabels[field] }}</NCheckbox
        ></NCheckboxGroup
      >
    </div>
    <p v-if="fields.includes('deliver')" class="p-muted">
      允许发起人在本次空间对话中指定收件人。每次发送还要核对收件资格。
    </p>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <div class="p-actions">
      <Btn :why="busy && '正在提交，收到结果后可关闭'" @click="emit('cancel')">取消</Btn>
      <Btn type="primary" :why="reason" @click="submit">提交独立审批</Btn>
    </div>
  </article>
</template>
