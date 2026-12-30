<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NCheckboxGroup, NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import ImportPanel from '../ImportPanel/index.vue'
import { computed, nextTick, onMounted, onScopeDispose, ref, watch } from 'vue'
import type { McpFormSuggestion } from '@mira/contracts/creation'
import { Check, Plug, RefreshCw } from '@lucide/vue'
import type {
  ActiveService,
  OnboardingReceipt,
  ProposedTool,
  ToolConnection,
  Verification,
} from '@mira/contracts/mcp'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { useUnsaved } from '../../../../../composables/useUi.ts'
import { can, PlatformError, principal, requestId } from '../../../../../utils/request/platform.ts'
import { managementFor } from '../../../../management/gateway/public.ts'
import { CreationPanel } from '../../../../workbench/agent/ui'
import {
  publishRequest,
  publishService,
  readOnboarding,
  retireService,
  toolConnections,
  verifyTools,
  visibleServices,
} from '../../client.ts'

const { busy, error, run } = useOperation()
const administrator = computed(() => managementFor(can).includes('tools.manage'))
const editable = computed(() => administrator.value && can('onboarding.verifyTools'))
const sources = ref<ToolConnection[]>([])
const services = ref<ActiveService[]>([])
const connectionId = ref('')
const operationId = ref('')
const serviceId = ref('')
const name = ref('')
const path = ref('')
const method = ref<'GET' | 'POST'>('GET')
const fields = ref<string[]>([])
const fieldsEdited = ref(false)
const formTitle = ref<HTMLElement>()
let formRevision = 0
onScopeDispose(() => {
  formRevision++
})
const review = ref<Verification>()
const opened = ref<ActiveService>()
const notice = ref('')
const dirty = ref(false)
useUnsaved(() => dirty.value)
const reason = computed(() => busy.value && '正在向网关核对，请等待操作完成。')
const source = computed(() => sources.value.find((s) => s.connectionId === connectionId.value))
const operation = computed(() => source.value?.operations.find((o) => o.id === operationId.value))
const prior = computed(() =>
  Math.max(0, ...services.value.filter((s) => s.serviceId === serviceId.value).map((s) => s.version)),
)
const user = principal.value!
const key = ['mira-onboarding', user.tenant, user.actor, user.identityEpoch, user.space].join('/')
const pending = ref('')
const lookup = ref('')
function remember(id: string) {
  pending.value = id
  lookup.value = id
  // Persist only an opaque operation number, never drafts, URLs or tokens.
  try {
    if (id) sessionStorage.setItem(key, id)
    else sessionStorage.removeItem(key)
  } catch {
    /* With browser storage blocked, the number remains available on screen. */
  }
}
const invalid = computed(() => {
  if (reason.value) return reason.value
  if (pending.value) return '请先按原操作号核对网关回执。'
  if (!source.value || !operation.value) return '请选择已获准的连接和操作。'
  if (!/^[a-z][a-z0-9_-]{1,47}$/.test(serviceId.value) || ['stock', 'procurement'].includes(serviceId.value))
    return '请用小写字母开头的 2 至 48 位服务标识，可含数字、下划线和连字符。stock 和 procurement 已保留。'
  if (!/^[a-z][a-z0-9_]{1,55}$/.test(name.value))
    return '请用小写字母开头的 2 至 56 位工具标识，可含数字和下划线。'
  if (!path.value.startsWith('/')) return '请填写已登记的相对路径。'
  if (!fields.value.length) return '请至少选择一个获准的返回字段。'
  if (operation.value.effect === 'unknown') return '操作后果未核实，请选择经核准的操作。'
  return false
})
watch(
  connectionId,
  () => {
    operationId.value = source.value?.operations[0]?.id ?? ''
  },
  { flush: 'sync' },
)
watch(
  operation,
  (op) => {
    method.value = op?.method ?? 'GET'
    path.value = op?.path ?? ''
    fields.value = op?.output.map((f) => f.name) ?? []
    fieldsEdited.value = false
  },
  { flush: 'sync' },
)
watch(
  [name, serviceId, operation, connectionId, path, method, fields],
  () => {
    formRevision++
    review.value = undefined
    notice.value = ''
  },
  { flush: 'sync' },
)
const mcpSource = computed(() => {
  const op = operation.value
  if (!op || op.effect === 'unknown' || !source.value || source.value.expiresMs <= Date.now()) return ''
  return [
    op.method + ' ' + op.path,
    '输入 ' + op.parameters.map((p) => p.name).join(', '),
    '返回 ' + op.output.map((f) => f.name).join(', '),
  ].join('\n')
})
function mcpReason(advice: McpFormSuggestion, forbidden: string, connection = source.value) {
  if (!editable.value || !can('onboarding.readResult')) return '请取得接入管理和核验权限后再填入。'
  if (pending.value || opened.value) return '请先核对原操作结果并返回接入表单。'
  const op = connection?.operations.find((item) => item.id === operationId.value)
  if (!op || !connection || connection.expiresMs <= Date.now()) return '请重新选择有效的已登记操作。'
  if (op.revision !== operation.value?.revision || op.effect !== operation.value.effect)
    return '登记操作已变化，请刷新后重新核对。'
  if (op.effect !== 'read' && (op.effect !== 'write' || forbidden.trim()))
    return '操作后果未核实或有禁止操作，请选择获准的只读操作。'
  if (
    op.method !== advice.method ||
    op.path !== advice.path ||
    op.parameters.length !== advice.parameters.length ||
    op.parameters.some((p, i) => p.name !== advice.parameters[i]) ||
    advice.fields.some((name) => !op.output.some((f) => f.name === name))
  )
    return '建议与所选操作不一致，请选择匹配的已登记操作或修订目标后重新生成。'
  if (method.value !== op.method || path.value !== op.path)
    return '将保留手动修改的方法和路径，请先核对并还原为已登记的值。'
  return false
}
function fillMcp(
  advice: McpFormSuggestion,
  forbidden: string,
  decide: (value: McpFormSuggestion) => Promise<boolean>,
) {
  if (mcpReason(advice, forbidden)) return
  const revision = formRevision
  return run(async () => {
    const current = (await toolConnections()).find((c) => c.connectionId === connectionId.value)
    if (!current || formRevision !== revision || mcpReason(advice, forbidden, current))
      throw Error('操作或表单已更改，请刷新后重新核对。')
    if (!(await decide(advice))) return
    if (formRevision !== revision || mcpReason(advice, forbidden, current))
      throw Error('表单已更改，未填入建议。请重新核对后再填入。')
    serviceId.value ||= advice.serviceId
    name.value ||= advice.name
    if (!fieldsEdited.value) fields.value = [...advice.fields]
    fieldsEdited.value = true
    review.value = undefined
    dirty.value = true
    notice.value = '已填入接入表单，保留手动填写和已确认的内容。请核对后再核验连接与样例。'
    await nextTick()
    formTitle.value?.focus()
  })
}
function proposal(): ProposedTool {
  const op = operation.value!
  return {
    name: name.value,
    operation: op.id,
    method: method.value,
    path: path.value,
    fields: fields.value,
    parameters: op.parameters.map((p) => p.name),
    routeRevision: op.revision,
    effect: op.effect === 'write' ? 'write' : 'read',
    sample: Object.fromEntries(op.parameters.map((p) => [p.name, p.choices[0]])),
  }
}
function restore(service: ActiveService, tool = service.tools[0]) {
  connectionId.value = service.connectionId
  operationId.value = tool.operation
  method.value = operation.value?.method ?? 'GET'
  path.value = operation.value?.path ?? ''
  serviceId.value = service.serviceId
  name.value = tool.name
  fields.value = tool.fields.map((f) => f.name)
  fieldsEdited.value = true
  review.value = undefined
  notice.value = ''
  dirty.value = false
  opened.value = undefined
}
async function refresh() {
  services.value = []
  const prior = opened.value
  opened.value = undefined
  services.value = await visibleServices()
  if (prior) {
    const current = services.value.find((s) => s.digest === prior.digest)
    if (current) opened.value = { ...current, requestId: prior.requestId }
    else if (prior.requestId) {
      const receipt = await readOnboarding(prior.requestId)
      if (receipt.state === 'published') opened.value = receipt
    }
  }
}
async function apply(result: OnboardingReceipt) {
  if (result.state === 'unknown') {
    notice.value = '网关尚未返回结果，请稍后按原号核对。'
    return
  }
  remember('')
  dirty.value = false
  if (result.state === 'published') {
    review.value = undefined
    opened.value = result
    notice.value = '服务已接入。'
    await refresh()
  } else if (result.state === 'retired') {
    opened.value = undefined
    review.value = undefined
    notice.value = '已停用 ' + result.serviceId + ' 第 ' + result.version + ' 版。'
    await refresh()
  } else {
    if (result.state === 'verified' && result.tools[0]) {
      connectionId.value = result.connectionId
      operationId.value = result.tools[0].operation
      method.value = operation.value?.method ?? 'GET'
      path.value = operation.value?.path ?? ''
      name.value = result.tools[0].name
      serviceId.value = result.serviceId
      fields.value = result.tools[0].fields.map((f) => f.name)
      fieldsEdited.value = true
    }
    review.value = result
  }
}
function send(id: string, work: () => Promise<OnboardingReceipt>) {
  return run(async () => {
    notice.value = ''
    remember(id)
    try {
      await apply(await work())
    } catch (cause) {
      if (cause instanceof PlatformError && cause.status < 500 && cause.code !== 'BAD_RESPONSE') remember('')
      throw cause
    }
  })
}
function recover() {
  const id = lookup.value
  return run(async () => {
    const result = await readOnboarding(id)
    remember(id)
    await apply(result)
  })
}
function discard() {
  connectionId.value = sources.value[0]?.connectionId ?? ''
  operationId.value = source.value?.operations[0]?.id ?? ''
  serviceId.value = name.value = ''
  method.value = operation.value?.method ?? 'GET'
  path.value = operation.value?.path ?? ''
  fields.value = operation.value?.output.map((f) => f.name) ?? []
  fieldsEdited.value = false
  dirty.value = false
}
function verify() {
  if (invalid.value) return
  const request = {
    requestId: requestId(),
    serviceId: serviceId.value,
    connectionId: connectionId.value,
    expectedRevision: prior.value,
    tools: [proposal()],
  }
  return send(request.requestId, () => verifyTools(request))
}
function publish() {
  if (!review.value || review.value.state !== 'verified') return
  const input = publishRequest(requestId(), review.value)
  return send(input.requestId, () => publishService(input))
}
function retire(service: ActiveService) {
  if (
    !window.confirm(
      '停用 ' + service.serviceId + ' 第 ' + service.version + ' 版后，该地址将停止接收新调用。确定继续吗？',
    )
  )
    return
  const id = requestId()
  return send(id, () => retireService(id, service))
}
function retest(service: ActiveService) {
  restore(service)
  return verify()
}
onMounted(() =>
  run(async () => {
    if (!can('onboarding.readResult')) return
    await refresh()
    if (!administrator.value) return
    try {
      remember(sessionStorage.getItem(key) ?? '')
    } catch {
      remember('')
    }
    if (editable.value || can('onboarding.importTools')) {
      sources.value = await toolConnections()
      connectionId.value = sources.value[0]?.connectionId ?? ''
    }
    if (pending.value) await apply(await readOnboarding(pending.value))
  }),
)
</script>

<template>
  <CreationPanel kind="mcp" :mcp-source="mcpSource">
    <template #mcp="{ suggestion, forbidden, decide, reason: blocked, accepted }">
      <strong
        >{{ accepted ? '已采纳的建议' : '接入建议' }} · {{ suggestion.method }} {{ suggestion.path }}</strong
      >
      <p>服务标识 {{ suggestion.serviceId }} · 工具标识 {{ suggestion.name }}</p>
      <p>输入 {{ suggestion.parameters.join('、') }} · 返回 {{ suggestion.fields.join('、') }}</p>
      <p v-if="serviceId || name || fieldsEdited" class="p-muted">
        将保留 {{ [serviceId, name, fieldsEdited && '已选返回字段'].filter(Boolean).join('、') }}。
      </p>
      <p v-if="mcpReason(suggestion, forbidden)" role="status">{{ mcpReason(suggestion, forbidden) }}</p>
      <p v-else class="p-muted">只填入下方表单，核验和创建接入仍需单独确认。</p>
      <div v-if="can('creation.accept')" class="p-row">
        <Btn
          type="primary"
          :why="blocked || reason || mcpReason(suggestion, forbidden)"
          @click="fillMcp(suggestion, forbidden, decide)"
        >
          {{ accepted ? '重新填入表单' : '采纳并填入表单' }}
        </Btn>
      </div>
    </template>
  </CreationPanel>
  <section v-if="can('onboarding.readResult')" class="p-panel p-stack" aria-label="自定义接入服务">
    <div class="p-between">
      <h2 class="p-row"><Plug />自定义接入服务</h2>
      <Btn :why="reason" @click="run(refresh)"><RefreshCw />刷新服务</Btn>
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="busy" class="p-muted" role="status">正在核对网关回执…</p>
    <div v-if="administrator" class="p-row recovery">
      <label
        >原操作号
        <TrimInput v-model="lookup" placeholder="粘贴操作号核对结果" :input-props="{ autocomplete: 'off' }"
      /></label>
      <Btn
        :why="
          reason ||
          (dirty && !pending && '请先完成当前接入或撤销草稿修改。') ||
          (!lookup && '请填写创建或停用时的原操作号。')
        "
        @click="recover"
        >按原号核对</Btn
      >
    </div>
    <p v-if="pending" role="status" class="p-muted">待核对 · {{ pending }}。结果确认前请保留此号码。</p>
    <template v-if="!pending">
      <div v-if="opened" class="p-stack detail">
        <h3 class="p-row">
          <Check />{{ opened.serviceId }} · 第 {{ opened.version }} 版<span class="p-badge">生效中</span>
        </h3>
        <p>{{ opened.instructions }}</p>
        <label>版本地址<NInput readonly :value="opened.address" /></label>
        <label
          >无密钥配置<NInput
            type="textarea"
            :rows="3"
            readonly
            :value="JSON.stringify(opened.connection, null, 2)"
          />
        </label>
        <article v-for="tool in opened.tools" :key="tool.definitionDigest">
          <strong>{{ tool.title }} · {{ tool.name }} v{{ tool.toolVersion }}</strong>
          <p>输入 {{ tool.parameters.map((p) => p.name + '（' + p.choices.join('、') + '）').join('、') }}</p>
          <p>输出 {{ tool.fields.map((f) => f.name + ' · ' + f.type).join('、') }}</p>
        </article>
        <p v-if="opened.requestId" class="p-muted">发布操作号 {{ opened.requestId }}</p>
        <div class="p-row">
          <Btn v-if="editable" :why="reason" @click="retest(opened)">重新测试样例</Btn>
          <Btn v-if="editable" :why="reason" @click="restore(opened)">回到原稿</Btn>
          <Btn :why="reason" @click="opened = undefined">返回清单</Btn>
          <Btn v-if="administrator && can('onboarding.retireService')" :why="reason" @click="retire(opened)"
            >停用此版</Btn
          >
        </div>
      </div>
      <template v-else>
        <div v-for="service in services" :key="service.digest" class="p-between service">
          <div>
            <strong>{{ service.serviceId }} · 第 {{ service.version }} 版</strong>
            <p class="p-muted">{{ service.tools.map((t) => t.name).join('、') }}</p>
          </div>
          <Btn :why="reason || (dirty && '请先完成当前接入或撤销草稿修改。')" @click="opened = service"
            >查看配置</Btn
          >
        </div>
        <p v-if="!busy && !error && !services.length" class="p-muted">
          当前空间暂无通过此入口接入的可用服务。
        </p>
        <ImportPanel
          v-if="administrator && can('onboarding.importTools')"
          :connections="sources"
          :services="services"
          @published="apply"
        />
        <div v-if="editable && sources.length" class="p-stack edit" @input="dirty = true">
          <h3 ref="formTitle" tabindex="-1">接入已获准的接口</h3>
          <div class="form-grid">
            <label
              >连接<BaseSelect
                v-model:value="connectionId"
                @update:value="dirty = true"
                :options="sources.map((s) => ({ value: s.connectionId, label: s.title }))"
            /></label>
            <label
              >已登记操作<BaseSelect
                v-model:value="operationId"
                @update:value="dirty = true"
                :options="
                  (source?.operations ?? []).map((op) => ({
                    value: op.id,
                    label: op.title + ' · ' + op.path,
                  }))
                "
            /></label>
            <label
              >服务标识<TrimInput
                v-model="serviceId"
                placeholder="例如 branches"
                :input-props="{ autocomplete: 'off' }"
            /></label>
            <label
              >工具标识<TrimInput
                v-model="name"
                placeholder="例如 store_inventory_list"
                :input-props="{ autocomplete: 'off' }"
            /></label>
            <label
              >方法<BaseSelect
                v-model:value="method"
                @update:value="dirty = true"
                :options="[
                  { value: 'GET', label: 'GET' },
                  { value: 'POST', label: 'POST' },
                ]"
            /></label>
            <label
              >已登记路径<TrimInput
                v-model="path"
                placeholder="/branches"
                :input-props="{ autocomplete: 'off' }"
            /></label>
          </div>
          <template v-if="operation">
            <p v-if="operation.effect === 'write'" class="p-muted">
              写入须两名不同审核人复核，并取得本人确认和企业许可。此处仅核验能力与样例，不会提交业务单。
            </p>
            <p v-else class="p-muted">核验会使用已登记的样例发起隔离查询。每项仅发送首个获准值。</p>
            <div class="p-row">
              <strong>输入</strong
              ><span v-for="p in operation.parameters" :key="p.name"
                >{{ p.name }} · {{ p.choices.join('、') }}</span
              >
            </div>
            <div class="p-row">
              <strong>返回字段</strong>
              <NCheckboxGroup v-model:value="fields" @update:value="dirty = fieldsEdited = true" class="p-row"
                ><NCheckbox v-for="f in operation.output" :key="f.name" :value="f.name">{{
                  f.name
                }}</NCheckbox></NCheckboxGroup
              >
            </div>
          </template>
          <div v-if="review" class="p-stack" role="status">
            <p v-for="check in review.checks" :key="check.name">
              {{ check.name }} ·
              {{
                check.state === 'verified'
                  ? check.rows === undefined
                    ? '写入条件已核实，待具体业务单独审批'
                    : '已核准只读操作，样例返回 ' + check.rows + ' 行'
                  : '核验未通过，请检查操作版本、方法、路径和字段范围。'
              }}
            </p>
            <p class="p-muted">核验操作号 {{ review.requestId }}</p>
          </div>
          <div class="p-row">
            <Btn :why="invalid" @click="verify">核验连接与样例</Btn>
            <Btn
              v-if="can('onboarding.publishService')"
              :why="reason || (review?.state !== 'verified' && '请先核验当前定义和样例，全部通过后可接入。')"
              @click="publish"
              >创建并接入</Btn
            >
            <Btn v-if="dirty" :why="reason" @click="discard">撤销草稿修改</Btn>
            <span v-if="prior" class="p-muted">将新增第 {{ prior + 1 }} 版，原版本保持可用。</span>
          </div>
        </div>
        <p v-else-if="editable && !busy" class="p-muted">
          尚无获准的连接，请联系接入管理员核对系统、凭据和使用期限。
        </p>
      </template>
    </template>
  </section>
</template>
<style scoped>
.service,
.edit,
.detail {
  border-top: 1px solid var(--line);
  padding-top: 16px;
}
.form-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr));
  gap: 14px;
}
label:not(.p-row) {
  display: grid;
  gap: 6px;
  font-size: 13px;
  min-width: 0;
}
.recovery {
  align-items: end;
}
.recovery label {
  flex: 1 1 280px;
}
article,
.service,
.detail {
  overflow-wrap: anywhere;
}
article p {
  margin-top: 5px;
}
</style>
