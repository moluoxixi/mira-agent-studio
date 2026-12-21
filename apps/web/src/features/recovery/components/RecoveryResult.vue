<script setup lang="ts">
import { recoveryLabels, type RecoveryEvent } from '@mira/domain/recovery'
defineProps<{ event: RecoveryEvent }>()
function date(at: number) {
  return new Date(at).toLocaleString('zh-CN', { hour12: false })
}
</script>
<template>
  <div class="stack small result">
    <div class="row wrap">
      <strong>{{ event.trigger === 'auto' ? '自动' : '' }}{{ recoveryLabels[event.kind] }}</strong>
      <span class="pill" :class="event.ok ? 'good' : 'bad'">{{ event.ok ? '通过' : '需处理' }}</span>
      <small>{{ date(event.at) }}</small>
    </div>
    <p>{{ event.message }}</p>
    <small v-if="event.snapshotAt"
      >快照时间 {{ date(event.snapshotAt)
      }}<template v-if="event.expires"> · 到期 {{ date(event.expires) }}</template></small
    >
    <p v-if="event.capacity" class="hint">
      {{ event.capacity.requested }} 次请求 · 峰值 {{ event.capacity.peak }} 并发 · 成功
      {{ event.capacity.completed }} 次 · 失败 {{ event.capacity.failed }} 次（{{
        event.capacity.failurePercent
      }}%） · 共 {{ event.capacity.durationMs }} 毫秒
    </p>
    <dl v-if="event.checks?.length" class="checks">
      <div v-for="check in event.checks" :key="check.label">
        <dt>
          <span class="pill" :class="check.ok ? 'good' : 'bad'">{{ check.ok ? '通过' : '未通过' }}</span>
          {{ check.label }}
        </dt>
        <dd>{{ check.detail }}</dd>
      </div>
    </dl>
  </div>
</template>
<style scoped>
.result {
  border-top: 1px solid var(--line);
  padding-top: 14px;
  font-size: 13px;
}
.checks {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 250px), 1fr));
  gap: 8px;
  margin: 0;
}
.checks > div {
  padding: 10px 12px;
  background: var(--muted);
  border-radius: 9px;
}
.checks dt {
  display: flex;
  gap: 6px;
  align-items: center;
  font-weight: 500;
}
.checks dd {
  margin: 6px 0 0;
  color: var(--soft);
  font-size: 12px;
  line-height: 1.65;
}
</style>
