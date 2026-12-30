<script setup lang="ts">
import { CheckCircle2, CircleDashed } from '@lucide/vue'
import { engines, providers, proofs, suiteReason, type Catalog, type Suite } from '../../suite'

defineProps<{ catalog: Catalog; selected?: string; why?: string | false }>()
defineEmits<{ select: [suite: Suite] }>()
</script>

<template>
  <section class="p-stack">
    <div class="p-row p-between">
      <h2>运行组合</h2>
      <span v-if="catalog.rehearsal" class="p-badge">本地演练 · 仅合成数据</span>
      <span v-else class="p-muted">未完成现场核验的组合不可发布</span>
    </div>
    <div class="matrix">
      <article
        v-for="suite in catalog.suites"
        :key="suite.suiteId"
        class="suite"
        :class="{ selected: selected === suite.suiteId }"
      >
        <div class="p-row p-between">
          <strong class="engine"
            ><code>{{ suite.suiteId }}</code> {{ providers[suite.provider] }} ·
            {{ engines[suite.engine] }}</strong
          >
          <span class="evidence" :class="{ allowed: suite.published }">
            <CheckCircle2 v-if="suite.published" :size="16" aria-hidden="true" /><CircleDashed
              v-else
              :size="16"
              aria-hidden="true"
            />
            {{ suite.published ? '已发布 · 演练' : proofs[suite.evidence] }}
          </span>
        </div>
        <p>
          {{ suiteReason(suite, catalog.rehearsal) || '当前空间可绑定这一修订，演练结果不用于现场验收。' }}
        </p>
        <div class="p-row p-between">
          <span v-if="suite.revision" class="p-muted"
            >修订 {{ suite.revision }} · 时限 {{ suite.timeoutSeconds }} 秒 · 保存预留
            {{ suite.saveReserveSeconds }} 秒</span
          >
          <span v-else class="p-muted">尚未配置</span>
          <Btn
            v-if="selected"
            :why="why"
            :aria-pressed="selected === suite.suiteId"
            :aria-label="
              '选择 ' + suite.suiteId + ' ' + providers[suite.provider] + ' ' + engines[suite.engine]
            "
            @click="$emit('select', suite)"
            >{{ selected === suite.suiteId ? '当前组合' : '选择' }}</Btn
          >
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.matrix {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.suite {
  border-radius: 14px;
  border: 1px solid var(--line);
  background: white;
  padding: 17px 18px;
  display: grid;
  gap: 12px;
  align-content: space-between;
  color: var(--text);
}
.suite.selected {
  border-color: var(--purple);
  box-shadow: 0 0 0 2px var(--lav);
}
.engine {
  font-size: 15px;
  color: var(--ink);
}
.engine code {
  display: inline-block;
  margin-right: 6px;
  background: var(--lav);
  padding: 3px 7px;
  color: var(--dark);
  border-radius: 7px;
  font-size: 13px;
}
.evidence {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 13px;
}
.allowed {
  color: var(--green);
}
@media (max-width: 860px) {
  .matrix {
    grid-template-columns: 1fr;
  }
}
</style>
