<script setup lang="ts">
import TrimInput from '../../../../../components/TrimInput/index.vue'
import { NCheckbox, NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, onMounted, onScopeDispose, ref } from 'vue'
import { ArrowUpRight, FileCheck2, RefreshCw, Send, XCircle } from '@lucide/vue'
import { can, principal, PlatformError } from '../../../../../utils/request/platform'
import { go } from '../../../../../router/navigation'
import {
  listConnections,
  type Connection,
  type ConnectionCatalog,
} from '../../../../settings/connections/public'
import { useResourceAction } from '../../../authoring/public'
import { ResourceNotice } from '../../../authoring/ui'
import {
  bindCard,
  cancelDelegation,
  directory,
  eligibleConnections,
  findOriginal,
  labels,
  moreHistory,
  openMessage,
  readDelegation,
  reviewCard,
  summarize,
  unresolved,
  type Delegation,
  type Directory,
  type RemoteCard,
  type Review,
} from '../../client'

const data = ref<Directory>()
const catalog = ref<ConnectionCatalog>()
const inspected = ref<{ link: Connection; card: Review }>()
const selected = ref('')
const connection = ref('')
const draft = ref('')
const originalId = ref('')
const opened = ref<Delegation>()
const op = useResourceAction(() => !!draft.value.trim())
const canSend = can('a2a.send') && can('a2a.read')
const space = principal.value?.space ?? ''
const available = computed(() => (catalog.value ? eligibleConnections(catalog.value, space) : []))
const connectionKey = (link: Connection) => link.id + ':' + link.version
const source = computed(() => available.value.find((row) => connectionKey(row) === connection.value))
const receiver = computed(() => data.value?.remote.find((card) => card.cardId === selected.value))
const pending = computed(() => unresolved(data.value?.history ?? [], selected.value))
const separate = ref(false)
const lookupReason = computed(
  () =>
    op.reason ||
    (!receiver.value && '请先选择发件时绑定的外部助手') ||
    (!/^[A-Za-z0-9_-]{1,96}$/.test(originalId.value) && '请输入原消息号，可使用字母、数字、下划线或短横线'),
)
const messageReason = computed(
  () =>
    op.reason ||
    (!receiver.value && '请先选择已绑定的外部助手') ||
    (!draft.value.trim() && '请填写要交给外部助手核对的内容') ||
    (pending.value && !separate.value && '请先核对原消息，另办不同的事项请明确选择新委托'),
)
const cancelReason = computed(
  () =>
    op.reason ||
    (!opened.value?.remoteTask && '对方确认远端任务编号后才可取消，请先查询') ||
    (opened.value?.state === 'cancel_pending' && '取消请求已送达平台，请核对原任务进度'),
)
const dateTime = (at: number) => new Date(at).toLocaleString('zh-CN', { hour12: false })
const tips: Record<string, string> = {
  sending: '平台已登记消息。请稍后按原消息查询。',
  unknown: '对方尚未确认是否受理。请按原消息核对，避免重复发件。',
  cancel_pending: '取消结果仍待确认。请查询原任务，完成回执可能稍后到达。',
  waiting: '远端需要补充材料或授权。请联系对方确认所需内容。',
  working: '对方已受理，正在处理。可在此查询最新进度。',
  failed: '远端处理失败。请核对连接、授权和消息内容。',
}
function cardTitle(card: RemoteCard) {
  return card.name + ' · ' + card.version + ' · ' + card.connectionId + ' v' + card.connectionRevision
}
function lookup(key: string) {
  return data.value?.remote.find((card) => card.cardId === key)?.name ?? '外部助手'
}
function clearDetails() {
  inspected.value = undefined
  opened.value = undefined
}
function clearVisible() {
  if (document.hidden) clearDetails()
}
async function checked<T>(work: () => Promise<T>) {
  try {
    const value = await work()
    op.guard()
    return value
  } catch (error) {
    clearDetails()
    if (error instanceof PlatformError) {
      if (['FORBIDDEN', 'NOT_VISIBLE', 'CONNECTION_UNAVAILABLE'].includes(error.code)) {
        data.value = undefined
        catalog.value = undefined
      }
      if (error.code === 'A2A_CARD_CHANGED') throw Error('远端名片或服务地址已变化。请重新检查并绑定名片。')
      if (error.code === 'CONNECTION_UNAVAILABLE')
        throw Error('原连接修订不可用，请由管理员核对服务目标和授权。')
    }
    throw error
  }
}

async function load() {
  const next = await checked(directory)
  originalId.value = ''
  separate.value = false
  data.value = next
  if (!next.remote.some((item) => item.cardId === selected.value))
    selected.value = next.remote[0]?.cardId ?? ''
}

function refresh() {
  if (!op.discard()) return
  clearDetails()
  draft.value = ''
  return op.run(async () => {
    await load()
    if (can('connections.list') && can('a2a.inspect')) {
      catalog.value = await checked(listConnections)
      if (!source.value) connection.value = available.value[0] ? connectionKey(available.value[0]) : ''
    }
  })
}

function inspect() {
  const link = source.value
  if (!link || op.reason) return
  inspected.value = undefined
  return op.run(async () => {
    const card = await checked(() => reviewCard(link))
    if (!document.hidden && connectionKey(link) === connection.value) inspected.value = { link, card }
  })
}
function bind() {
  const proof = inspected.value
  if (!proof || op.reason) return
  return op.submit(async (command) => {
    const card = await checked(() => bindCard(command, proof.link, proof.card))
    inspected.value = undefined
    await load()
    if (!draft.value.trim() && data.value?.remote.some((item) => item.cardId === card)) selected.value = card
  }, '已绑定核对过的名片和连接版本。')
}

function choose(card: RemoteCard) {
  if (selected.value === card.cardId || !op.discard()) return
  draft.value = ''
  originalId.value = ''
  selected.value = card.cardId
  separate.value = false
  opened.value = undefined
  document.querySelector<HTMLTextAreaElement>('#delegation-message')?.focus()
}

function show(row: Delegation) {
  separate.value = false
  if (!document.hidden) opened.value = row
  const current = data.value
  if (!current) return
  current.history = [
    summarize(row),
    ...current.history.filter((item) => item.delegationId !== row.delegationId),
  ]
}
function send() {
  const target = receiver.value
  if (!target || messageReason.value) return
  const perform = openMessage(target, draft.value)
  return op.submit(async ({ requestId }) => {
    try {
      const result = await checked(() => perform(requestId))
      draft.value = ''
      show(result)
    } catch (error) {
      if (!(error instanceof PlatformError) || error.code !== 'A2A_PENDING_MESSAGE') throw error
      separate.value = false
      await load()
      throw Error('相同内容仍有待核对的委托，未再次发送。请查询原消息。')
    }
  })
}
function read(row: Delegation) {
  if (op.reason) return
  opened.value = undefined
  return op.run(async () => show(await checked(() => readDelegation(row))))
}
function earlier() {
  const current = data.value
  if (!current?.next || op.reason) return
  opened.value = undefined
  return op.run(async () => {
    data.value = await checked(() => moreHistory(current))
  })
}
function lookupOriginal() {
  const target = receiver.value
  const messageId = originalId.value
  if (!target || lookupReason.value) return
  opened.value = undefined
  return op.run(async () => {
    const row = await checked(() => findOriginal(target.cardId, messageId))
    if (!row) throw Error('此助手下没有可查看的原消息，请核对所选助手和消息号。')
    show(await checked(() => readDelegation(row)))
  })
}
function cancel() {
  if (
    !opened.value ||
    cancelReason.value ||
    !window.confirm('向对方申请取消这条委托？已完成的操作不会撤销。')
  )
    return
  const perform = cancelDelegation(opened.value)
  return op.submit(async ({ requestId }) => show(await checked(() => perform(requestId))))
}

onMounted(() => {
  document.addEventListener('visibilitychange', clearVisible)
  refresh()
})
onScopeDispose(() => document.removeEventListener('visibilitychange', clearVisible))
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>外部助手协作</h1>
        <p>通过已授权的服务收发委托。发给外部助手的任务在对方运行。</p>
      </div>
      <Btn :why="op.reason" @click="refresh"><RefreshCw :size="15" aria-hidden="true" />刷新名片</Btn>
    </header>
    <ResourceNotice :op="op" />
    <div v-if="data" class="a2a-grid">
      <section class="p-panel p-stack">
        <h2>可委托的助手</h2>
        <p v-if="!data.remote.length" class="p-muted">
          当前空间还没有可用的外部助手。请检查连接和授权，绑定远端名片后再试。
        </p>
        <div v-else class="p-stack">
          <Btn
            v-for="card of data.remote"
            :key="card.cardId"
            class="target"
            :aria-pressed="card.cardId === selected"
            :why="op.reason"
            @click="choose(card)"
          >
            <span>{{ cardTitle(card) }}</span><ArrowUpRight aria-hidden="true" :size="15" />
          </Btn>
        </div>
        <form v-if="canSend && receiver" class="p-stack" @submit.prevent="send">
          <div v-if="pending" class="p-stack receipt">
            <p role="status">
              有一笔委托仍待核对，请按原消息号查询进度。消息号 <code>{{ pending.messageId }}</code>
            </p>
            <Btn :why="op.reason" @click="read(pending)">核对待办委托</Btn>
            <NCheckbox v-model:checked="separate">我要另发内容不同的新委托</NCheckbox>
          </div>
          <label class="p-field" for="delegation-message">交给 {{ receiver.name }} 的内容</label>
          <NInput
            type="textarea"
            v-if="!op.reason"
            v-model:value="draft"
            :rows="5"
            maxlength="10000"
            placeholder="例如，请复核这份已经脱敏的采购摘要"
            :input-props="{ id: 'delegation-message', 'aria-describedby': 'outside' }"
          />
          <p v-else class="p-muted">本次消息已锁定，请等待核对完成。</p>
          <small id="outside" class="p-muted"
            >仅发送本次填写的文本。请先确认允许对外共享，不要填写凭据或内部私稿。</small
          >
          <div class="p-row p-between">
            <small>{{ draft.length }} / 10000</small>
            <Btn attr-type="submit" type="primary" :why="messageReason"
              ><Send :size="15" aria-hidden="true" />发送委托</Btn
            >
          </div>
        </form>
        <p v-else-if="data.remote.length" class="p-muted">需同时开通发送和查询权限才能发件。</p>
      </section>
      <section v-if="can('a2a.read')" class="p-panel p-stack">
        <h2>我的委托</h2>
        <form v-if="receiver" class="p-row" @submit.prevent="lookupOriginal">
          <label class="p-field">
            {{ receiver.name }} 的原消息号
            <TrimInput
              v-model="originalId"
              maxlength="96"
              :readonly="!!op.reason"
              :input-props="{ autocomplete: 'off' }"
            />
          </label>
          <Btn attr-type="submit" :why="lookupReason">按原号查询</Btn>
        </form>
        <p v-if="!data.history.length" class="p-muted">暂无委托。发件后可在这里查询原消息和取消进度。</p>
        <article v-if="opened" class="receipt p-stack" aria-live="polite">
          <div class="p-row p-between">
            <strong>{{ lookup(opened.cardId) }}</strong><span>{{ labels[opened.state] }}</span>
          </div>
          <p v-if="tips[opened.state]" class="p-muted">{{ tips[opened.state] }}</p>
          <p v-if="opened.result" class="result">{{ opened.result }}</p>
          <details>
            <summary>核对原消息</summary>
            <p>
              消息号 <code>{{ opened.messageId }}</code>
            </p>
            <p>
              委托号 <code>{{ opened.delegationId }}</code>
            </p>
            <p v-if="opened.remoteTask">
              远端任务号 <code>{{ opened.remoteTask }}</code>
            </p>
          </details>
          <div class="p-row">
            <Btn :why="op.reason" @click="read(opened)">查询原消息</Btn>
            <Btn
              v-if="can('a2a.cancel') && !['done', 'cancelled', 'failed'].includes(opened.state)"
              :why="cancelReason"
              @click="cancel"
              ><XCircle :size="15" aria-hidden="true" />申请取消</Btn
            >
          </div>
        </article>
        <div v-for="row in data.history" :key="row.delegationId" class="p-row p-between record">
          <div>
            <strong>{{ lookup(row.cardId) }}</strong>
            <small class="p-muted">{{ dateTime(row.createdMs) }} · {{ labels[row.state] }}</small>
            <small
              >消息号 <code>{{ row.messageId }}</code></small
            >
          </div>
          <Btn
            :why="op.reason"
            :aria-label="'查询 ' + lookup(row.cardId) + ' 的消息 ' + row.messageId"
            @click="read(row)"
            >查回执</Btn
          >
        </div>
        <Btn v-if="data.next" :why="op.reason" @click="earlier">加载更多委托</Btn>
      </section>
      <section v-if="can('a2a.inspect')" class="p-panel p-stack">
        <h2>核对远端名片</h2>
        <p v-if="!can('connections.list')" class="p-muted">
          请先申请连接目录查看权限，再从当前空间的授权连接中选择。
        </p>
        <template v-else>
          <label v-if="available.length && !op.reason" class="p-field"
            >已授权的协作连接
            <BaseSelect
              v-model:value="connection"
              @update:value="inspected = undefined"
              :options="
                available.map((link) => ({
                  value: connectionKey(link),
                  label: link.id + ' · v' + link.version,
                }))
              "
            />
          </label>
          <p v-if="!available.length" class="p-muted">
            请在系统连接中为本空间启用外部助手协作用途，然后刷新名片。
          </p>
          <div class="p-row">
            <Btn :why="op.reason || (!source && '请先授权当前空间的协作连接')" @click="inspect">
              <FileCheck2 :size="15" aria-hidden="true" />检查名片</Btn
            >
            <Btn :why="op.reason" @click="go('connections/a2a')">管理协作连接</Btn>
          </div>
          <div v-if="inspected" class="receipt p-stack">
            <strong>{{ inspected.card.name }} · {{ inspected.card.version }}</strong>
            <small>发送地址</small>
            <code>{{ inspected.card.endpoint }}</code>
            <details>
              <summary>查看名片摘要</summary>
              <code>{{ inspected.card.digest }}</code>
            </details>
            <Btn v-if="can('a2a.bind')" type="primary" :why="op.reason" @click="bind">确认并绑定这版名片</Btn>
          </div>
        </template>
      </section>
      <section class="p-panel p-stack">
        <h2>本空间对外开放的助手</h2>
        <p class="p-muted">仅列出当前获准接收入站文本的助手版本。外部应用仍须通过独立身份验证。</p>
        <p v-if="!data.local.length" class="p-muted">当前没有对外开放的助手版本。</p>
        <div v-for="item in data.local" :key="item.basisId" class="record">
          <strong>{{ item.title }} · v{{ item.version }}</strong>
          <small class="p-muted"
            >{{ item.fields.includes('text') ? '允许文本' : '未开放文本' }} ·
            {{ dateTime(item.expiresMs) }} 到期</small
          >
          <details>
            <summary>查看接入信息</summary>
            <p>
              助手标识 <code>{{ item.agentId }}</code>
            </p>
            <p>
              授权路径 <code>{{ item.basisId }}</code>
            </p>
          </details>
        </div>
      </section>
    </div>
  </div>
</template>
<style scoped>
.a2a-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 23rem), 1fr));
  gap: 1rem;
  align-items: start;
}
.a2a-grid > * {
  min-width: 0;
}
.a2a-grid :is(code, p, strong, span) {
  overflow-wrap: anywhere;
}
:deep(.target) {
  height: auto;
  min-height: 38px;
  justify-content: space-between;
  white-space: normal;
  text-align: left;
}
:deep(.target[aria-pressed='true']) {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 7%, white);
}
.receipt {
  padding: 1rem;
  border: 1px solid var(--line);
  border-radius: 12px;
}
.record {
  border-top: 1px solid var(--line);
  padding: 0.75rem 0;
}
.record small {
  display: block;
  margin-top: 0.25rem;
}
.result {
  white-space: pre-wrap;
}
</style>
