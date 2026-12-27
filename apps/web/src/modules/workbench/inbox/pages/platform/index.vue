<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { go } from '../../../../../router/navigation.ts'
import { can } from '../../../../../utils/request/platform.ts'
import { moment, pendingReason, useSubmission } from '../../../../management/governance/public.ts'
import { collectPending, type Pending } from '../../pending.ts'
import {
  changeConsent,
  changeRoute,
  externalReceipt,
  externalSend,
  externalSettings,
  listNotices,
  noticeStage,
  openNotice,
  receiptStatus,
  sendNotice,
  settings,
} from '../../client.ts'

const { run, busy, error, success } = useOperation()
const submit = useSubmission()
const preferences = ref<Awaited<ReturnType<typeof settings>>>()
const external = ref<Awaited<ReturnType<typeof externalSettings>>>()
const reports = ref<Record<string, Awaited<ReturnType<typeof externalReceipt>>>>({})
const queue = ref<Pending[]>([])
const unavailable = ref<string[]>([])
const deliveryStates: Record<string, string> = {
  delivered: '接收端已确认送达',
  declined: '接收端已拒绝',
  unknown: '响应待核，按原编号查询',
  prepared: '尚未开始投递',
  sending: '正在投递，按原编号查询',
  missing: '接收端未查到原编号，请继续核对',
}
const externalReason = computed(
  () =>
    (busy.value && pendingReason) ||
    (!external.value?.enabled && '企业外部提醒未开通，请联系管理员开启。') ||
    (!external.value?.consent && '请先同意接收企业外部提醒。'),
)
const records = ref<Awaited<ReturnType<typeof listNotices>>>([])
const receipts = ref<Record<string, Awaited<ReturnType<typeof receiptStatus>>>>({})
const deliveryReason = computed(
  () =>
    (busy.value && pendingReason) ||
    (!preferences.value?.enabled && '站内提醒未启用，请联系管理员开启。') ||
    (!preferences.value?.consent && '请先同意接收站内提醒。'),
)
async function load() {
  receipts.value = {}
  reports.value = {}
  records.value = []
  preferences.value = undefined
  external.value = undefined
  queue.value = []
  unavailable.value = []
  const pending = await collectPending(undefined, false)
  queue.value = pending.items
  unavailable.value = pending.unavailable
  if (can('notices.settings')) {
    preferences.value = await settings()
    external.value = await externalSettings()
  }
  if (can('notices.list') && can('governance.inspect')) records.value = await listNotices()
}
function configure(company: boolean, outside = false) {
  const value = outside ? external.value : preferences.value
  if (!value) return
  if (
    company &&
    !window.confirm(
      outside
        ? '修改会影响全企业的外部提醒，原有同意将失效。确认继续？'
        : '本次修改会影响全企业的站内提醒投递。确认继续？',
    )
  )
    return
  return run(async () => {
    await submit(company ? changeRoute : changeConsent, {
      ...(outside ? { channel: 'enterprise' } : {}),
      enabled: !(company ? value.enabled : value.consent),
      expectedRevision: company ? value.revision : value.consentRevision,
    })
    await load()
  }, '通知偏好已更新。')
}
function open(noticeId: string) {
  void run(async () => {
    const item = await submit(openNotice, { noticeId })
    go('governance/' + item.incidentId)
  })
}
function check(noticeId: string, send: boolean) {
  void run(async () => {
    delete receipts.value[noticeId]
    receipts.value[noticeId] = send
      ? await submit(sendNotice, { noticeId })
      : await receiptStatus({ noticeId })
  })
}
function checkExternal(noticeId: string, send: boolean) {
  if (externalReason.value) return
  return run(async () => {
    delete reports.value[noticeId]
    reports.value[noticeId] = send
      ? await submit(externalSend, { noticeId })
      : await externalReceipt(noticeId)
  })
}
onMounted(() => run(load))
</script>

<template>
  <div class="p-page" :aria-busy="busy">
    <div class="p-heading">
      <div>
        <h1>待办与通知</h1>
        <p>站内待办按当前职责显示。事项交接、办结或过期后会从列表移除。</p>
      </div>
      <Btn class="secondary" :why="busy && pendingReason" @click="run(load)">刷新通知</Btn>
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <p v-if="success" role="status" class="p-success">{{ success }}</p>
    <section v-if="queue.length || unavailable.length" class="p-panel p-stack">
      <h2>需要我办理</h2>
      <p v-if="unavailable.length" class="p-muted" role="status">
        {{ unavailable.join('、') }}暂未更新，请刷新重试。
      </p>
      <article v-for="item in queue" :key="item.kind + item.id" class="p-between">
        <div>
          <strong>{{ item.label }} · {{ item.id.slice(-10) }}</strong>
          <p class="p-muted">
            {{ item.state
            }}<span v-if="item.expiresMs">
              · {{ item.expiresMs < Date.now() ? '已逾期' : '截至' }} {{ moment(item.expiresMs) }}</span
            >
          </p>
        </div>
        <Btn class="secondary" :why="busy && pendingReason" @click="go(item.path)">去办理</Btn>
      </article>
    </section>
    <p v-else-if="!busy && !error && !records.length" class="p-panel p-muted">目前没有需要你处理的事项。</p>
    <section v-if="preferences" class="p-panel p-stack">
      <div class="p-between">
        <div>
          <h2>站内提醒</h2>
          <p class="p-muted">
            {{ preferences.enabled ? '企业已启用' : '企业未启用' }} ·
            {{ preferences.consent ? '我已同意接收' : '我尚未同意接收' }}
          </p>
          <p class="p-muted">企业开启通道且你同意后，才能向你投递提醒。停止接收提醒仍可查看和处理待办。</p>
        </div>
        <div class="p-row">
          <Btn
            v-if="can('notices.route')"
            class="secondary"
            :why="busy && pendingReason"
            @click="configure(true)"
            >{{ preferences.enabled ? '关闭企业通道' : '开启企业通道' }}</Btn
          >
          <Btn
            v-if="can('notices.consent')"
            class="primary"
            :why="(busy && pendingReason) || (!preferences.revision && '请先由企业管理员开通站内提醒。')"
            @click="configure(false)"
            >{{ preferences.consent ? '停止接收提醒' : '同意接收提醒' }}</Btn
          >
        </div>
      </div>
    </section>
    <section v-if="external?.available" class="p-panel p-stack">
      <div class="p-between">
        <h2>企业外部提醒 <span class="p-badge">本机演练</span></h2>
        <div class="p-row">
          <Btn
            v-if="can('notices.route')"
            class="secondary"
            :why="busy && pendingReason"
            @click="configure(true, true)"
          >
            {{ external.enabled ? '关闭外部通道' : '开启外部通道' }}
          </Btn>
          <Btn
            v-if="can('notices.consent')"
            class="primary"
            :why="(busy && pendingReason) || (!external.enabled && '请先由企业管理员开通外部提醒。')"
            @click="configure(false, true)"
            >{{ external.consent ? '停止接收外部提醒' : '同意接收 30 天' }}</Btn
          >
        </div>
      </div>
      <p>
        {{ external.enabled ? '企业已启用' : '企业未启用' }} ·
        {{ external.consent ? '我已同意接收，有效至 ' + moment(external.expiresMs) : '我尚未同意接收' }}
      </p>
      <p class="p-muted">
        仅向本机演练接收端发送投递编号和匿名收件标识。扫描或查看通知时可自动投递，详情仍需回到工作台查看。若响应丢失，按原编号核对，不重复发送。
      </p>
    </section>
    <section
      v-if="records.length && can('notices.list') && can('governance.inspect')"
      class="p-panel p-stack"
    >
      <h2>治理待办</h2>
      <article v-for="item in records" :key="item.noticeId" class="p-stack">
        <div class="p-between">
          <div>
            <strong>治理事项 · {{ item.incidentId.slice(-10) }} · {{ noticeStage(item.latest) }}</strong>
            <span v-if="!item.seen" class="p-badge">未读</span>
            <p class="p-muted">第 {{ item.revision }} 版 · 有效至 {{ moment(item.expiresMs) }}</p>
          </div>
          <div class="p-row">
            <Btn
              v-if="can('notices.send')"
              class="secondary"
              :why="deliveryReason"
              @click="check(item.noticeId, true)"
              >投递站内提醒</Btn
            >
            <Btn
              v-if="can('notices.receipt')"
              class="secondary"
              :why="busy && pendingReason"
              @click="check(item.noticeId, false)"
              >查看站内回执</Btn
            >
            <template v-if="external?.available && can('notices.receipt')">
              <Btn
                v-if="can('notices.send') && !reports[item.noticeId]"
                class="secondary"
                :why="externalReason"
                @click="checkExternal(item.noticeId, true)"
                >投递或核对外部提醒</Btn
              >
              <Btn class="secondary" :why="externalReason" @click="checkExternal(item.noticeId, false)"
                >按原编号核对</Btn
              >
            </template>
            <Btn
              v-if="can('notices.open')"
              class="primary"
              :why="busy && pendingReason"
              @click="open(item.noticeId)"
              >打开事项</Btn
            >
            <Btn
              v-else
              class="secondary"
              :why="busy && pendingReason"
              @click="go('governance/' + item.incidentId)"
              >查看事项</Btn
            >
          </div>
        </div>
        <p v-if="receipts[item.noticeId]" class="p-muted">
          {{ receipts[item.noticeId].state === 'delivered' ? '站内已送达' : '等待送达' }} ·
          {{ moment(receipts[item.noticeId].deliveredMs) }} · {{ receipts[item.noticeId].deliveryId }}
        </p>
        <p v-if="reports[item.noticeId]" class="p-muted" role="status">
          {{ deliveryStates[reports[item.noticeId].state] }} · {{ reports[item.noticeId].deliveryId }}
          <span v-if="reports[item.noticeId].deliveredMs">
            · {{ moment(reports[item.noticeId].deliveredMs!) }}</span
          >
        </p>
      </article>
    </section>
  </div>
</template>

<style scoped>
article {
  border-top: 1px solid var(--line);
  padding-top: 16px;
}
article p {
  margin: 6px 0 0;
  overflow-wrap: anywhere;
}
</style>
