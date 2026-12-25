<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, CircleAlert, CheckCircle2, ClipboardCheck } from '@lucide/vue'
import type { PlatformInfo, RuntimeReview } from '@mira/domain/web'
import { dateTime } from '../../../../../utils/time'
import { intoClipboard } from '../../../../../composables/useUi'
const props = defineProps<{
  review: RuntimeReview
  sandbox?: PlatformInfo['sandbox']
  queue?: PlatformInfo['queue']
}>()
const rows = computed(() => {
  const r = props.review,
    pool = props.sandbox,
    workers = pool?.workers
  const queueOffline = props.queue?.online === false
  const offline = workers ? workers.total - workers.online : pool?.online === false ? 1 : 0
  return [
    {
      name: '队列与执行权',
      issue: queueOffline || r.waiting > 0 || r.expired > 0,
      value:
        [
          queueOffline ? '队列离线' : '',
          r.waiting ? '超时排队 ' + r.waiting + ' 项' : '',
          r.expired ? '执行权失效 ' + r.expired + ' 项' : '',
        ]
          .filter(Boolean)
          .join(' · ') || '未见积压',
      help: '统计到期超过 5 分钟仍未开始的任务，以及缺少有效租约的运行中任务。先检查队列和工作区容量，再由发起人到任务中心确认原进度。',
    },
    {
      name: '工作区回收',
      issue: offline > 0 || r.cleanup > 0 || !!pool?.cleanup || pool?.mode === 'text',
      value:
        [
          pool?.mode === 'text' ? '未启用隔离' : '',
          offline ? '节点不可用 ' + offline + ' 个' : '',
          r.cleanup ? '待核对 ' + r.cleanup + ' 次运行' : '',
          pool?.cleanup ? '待清理 ' + pool.cleanup + ' 项' : '',
        ]
          .filter(Boolean)
          .join(' · ') || '无待回收记录',
      help: '检查本机隔离服务或原执行节点。恢复连接后刷新概览，确认旧工作区已回收。文字模式仅适合单人本机体验。',
    },
    {
      name: '业务回执',
      issue: r.receipts > 0,
      value: r.receipts ? r.receipts + ' 项待核对' : '无待核对记录',
      help: '包含结果未知、已受理和发送超过 5 分钟的操作。请各团队到「业务权限与回执」按原编号核实，得到结果前不要再次提交。',
    },
    {
      name: '任务结束提醒',
      issue: r.manual > 0,
      value: r.manual
        ? r.manual + ' 项需人工核对'
        : r.pending
          ? r.pending + ' 项投递中'
          : r.notices
            ? '无待核对记录'
            : '未启用',
      help: '仅统计授权的结束提醒。收件人可在任务详情里核对通知回执。渠道接收只能证明提醒已送达渠道，业务结果请查原记录。',
    },
  ]
})
const issues = computed(() => rows.value.filter((row) => row.issue).length)
function copy() {
  const lines = ['Mira 运行巡检 · ' + dateTime(props.review.at)]
  for (const row of rows.value) lines.push(row.name + ' · ' + row.value + (row.issue ? '\n' + row.help : ''))
  return intoClipboard(lines.join('\n'))
}
</script>
<template>
  <section class="web-card review" aria-label="运行巡检">
    <div class="row wrap">
      <div class="grow">
        <h3>运行巡检</h3>
        <small>{{ dateTime(review.at) }} · {{ issues ? issues + ' 类情况需留意' : '暂无异常提示' }}</small>
      </div>
      <Btn class="secondary sm" @click="copy"><ClipboardCheck />复制巡检摘要</Btn>
    </div>
    <div class="checks">
      <details v-for="row in rows" :key="row.name" :class="{ issue: row.issue }">
        <summary>
          <CircleAlert v-if="row.issue" /><CheckCircle2 v-else />
          <span>{{ row.name }}</span>
          <strong>{{ row.value }}</strong>
          <ChevronDown class="arrow" />
        </summary>
        <p>{{ row.help }}</p>
      </details>
    </div>
  </section>
</template>
<style scoped>
.review h3 {
  margin-bottom: 4px;
}
.checks {
  margin-top: 16px;
  border-top: 1px solid var(--line);
}
details {
  border-bottom: 1px solid var(--line);
}
details:last-child {
  border-bottom: none;
}
summary {
  display: grid;
  grid-template-columns: 18px minmax(110px, 1fr) minmax(0, 2fr) 16px;
  align-items: center;
  gap: 10px;
  cursor: pointer;
  padding: 13px 0;
  list-style: none;
}
summary::-webkit-details-marker {
  display: none;
}
summary span {
  font-size: 14px;
  font-weight: 550;
}
summary strong {
  color: var(--text);
  font-weight: 450;
  text-align: right;
  font-size: 13px;
}
summary svg {
  color: var(--green);
  width: 16px;
  height: 16px;
}
summary .arrow {
  color: var(--soft);
}
details[open] .arrow {
  transform: rotate(180deg);
}
.issue svg:first-child,
.issue strong {
  color: var(--red);
}
details p {
  font-size: 13px;
  line-height: 1.7;
  color: var(--text);
  margin: 0 26px 15px 28px;
}
@media (max-width: 540px) {
  summary {
    gap: 6px;
    grid-template-columns: 16px auto 1fr 16px;
  }
  summary span {
    font-size: 13px;
  }
  summary strong {
    font-size: 12px;
    overflow-wrap: anywhere;
  }
  details p {
    margin-left: 22px;
    margin-right: 0;
  }
}
</style>
