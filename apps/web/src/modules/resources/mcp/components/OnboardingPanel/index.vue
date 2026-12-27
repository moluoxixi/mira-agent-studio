<script setup lang="ts">
import ImportPanel from '../ImportPanel/index.vue'
import { computed, onMounted, ref, watch } from 'vue'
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
  if (!/^[a-z][a-z0-9_-]{1,47}$/.test(serviceId.value) || serviceId.value === 'stock')
    return '请用小写字母开头的 2 至 48 位服务标识，可含数字、下划线和连字符。stock 已保留。'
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
  },
  { flush: 'sync' },
)
watch(
  [name, serviceId, operation, connectionId, path, method, fields],
  () => {
    review.value = undefined
    notice.value = ''
  },
  { flush: 'sync' },
)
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
  <section class="p-panel p-stack" aria-label="已接入服务">
    <div class="p-between">
      <h2 class="p-row"><Plug />已接入服务</h2>
      <Btn class="secondary" :why="reason" @click="run(refresh)"><RefreshCw />刷新服务</Btn>
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <p v-if="notice" role="status">{{ notice }}</p>
    <p v-if="busy" class="p-muted" role="status">正在核对网关回执…</p>
    <div v-if="administrator" class="p-row recovery">
      <label
        >原操作号 <input v-model.trim="lookup" autocomplete="off" placeholder="粘贴操作号核对结果"
      /></label>
      <Btn
        class="secondary"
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
        <label>版本地址<input readonly :value="opened.address" /></label>
        <label
          >无密钥配置<textarea rows="3" readonly :value="JSON.stringify(opened.connection, null, 2)" />
        </label>
        <article v-for="tool in opened.tools" :key="tool.definitionDigest">
          <strong>{{ tool.title }} · {{ tool.name }} v{{ tool.toolVersion }}</strong>
          <p>输入 {{ tool.parameters.map((p) => p.name + '（' + p.choices.join('、') + '）').join('、') }}</p>
          <p>输出 {{ tool.fields.map((f) => f.name + ' · ' + f.type).join('、') }}</p>
        </article>
        <p v-if="opened.requestId" class="p-muted">发布操作号 {{ opened.requestId }}</p>
        <div class="p-row">
          <Btn v-if="editable" :why="reason" @click="retest(opened)">重新测试样例</Btn>
          <Btn v-if="editable" class="secondary" :why="reason" @click="restore(opened)">回到原稿</Btn>
          <Btn class="secondary" :why="reason" @click="opened = undefined">返回清单</Btn>
          <Btn
            v-if="administrator && can('onboarding.retireService')"
            class="secondary"
            :why="reason"
            @click="retire(opened)"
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
          <Btn
            class="secondary"
            :why="reason || (dirty && '请先完成当前接入或撤销草稿修改。')"
            @click="opened = service"
            >查看配置</Btn
          >
        </div>
        <p v-if="!busy && !services.length" class="p-muted">当前空间暂无可用的接入服务。</p>
        <ImportPanel
          v-if="administrator && can('onboarding.importTools')"
          :connections="sources"
          :services="services"
          @published="apply"
        />
        <div v-if="editable && sources.length" class="p-stack edit" @input="dirty = true">
          <h3>接入已获准的接口</h3>
          <div class="form-grid">
            <label
              >连接<select v-model="connectionId">
                <option v-for="s in sources" :key="s.connectionId" :value="s.connectionId">
                  {{ s.title }}
                </option>
              </select></label
            >
            <label
              >已登记操作<select v-model="operationId">
                <option v-for="op in source?.operations" :key="op.id" :value="op.id">
                  {{ op.title }} · {{ op.path }}
                </option>
              </select></label
            >
            <label
              >服务标识<input v-model.trim="serviceId" autocomplete="off" placeholder="例如 branches"
            /></label>
            <label
              >工具标识<input v-model.trim="name" autocomplete="off" placeholder="例如 store_inventory_list"
            /></label>
            <label
              >方法<select v-model="method">
                <option>GET</option>
                <option>POST</option>
              </select></label
            >
            <label>已登记路径<input v-model.trim="path" autocomplete="off" placeholder="/branches" /></label>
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
              <label v-for="f in operation.output" :key="f.name" class="p-row"
                ><input v-model="fields" type="checkbox" :value="f.name" />{{ f.name }}</label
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
            <Btn v-if="dirty" class="secondary" :why="reason" @click="discard">撤销草稿修改</Btn>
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
input:not([type='checkbox']),
select,
textarea {
  width: 100%;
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
