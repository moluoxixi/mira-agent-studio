<script setup lang="ts">
import { computed } from 'vue'
import { impactKinds } from '@mira/domain/impact'
import type { ImpactItem, ImpactChange } from '@mira/contracts/impact'
const props = defineProps<{ items: ImpactItem[]; changes?: ImpactChange[] }>()
const groups = computed(() =>
  Object.entries(impactKinds)
    .map(([kind, name]) => ({
      kind,
      name,
      items: props.items.filter((item) => item.kind === kind),
    }))
    .filter((group) => group.items.length),
)
</script>
<template>
  <div class="stack details">
    <div v-if="changes?.length" class="changes">
      <section v-for="(change, i) of changes" :key="i">
        <b>{{ change.target }}</b>
        <div class="compare">
          <span>{{ change.before }}</span><span aria-label="变更为">→</span
          ><strong>{{ change.after }}</strong>
        </div>
      </section>
    </div>
    <div v-if="items.length" class="groups">
      <details v-for="group in groups" :key="group.kind" open>
        <summary>
          {{ group.name }} <small>{{ group.items.length }} 项</small>
        </summary>
        <div v-for="item in group.items" :key="item.id" class="effect">
          <div>
            {{ item.name }}<small class="mono">{{ item.id }}</small>
          </div>
          <b>{{ item.action }}</b>
        </div>
      </details>
    </div>
  </div>
</template>
<style scoped>
.details {
  overflow-wrap: anywhere;
}
.changes {
  background: var(--muted);
  border-radius: 12px;
  padding: 0 16px;
}
section {
  padding: 13px 0;
}
.compare {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 18px minmax(0, 1fr);
  gap: 10px;
  align-items: center;
  margin-top: 6px;
  color: var(--text);
  font-size: 13px;
}
.compare strong {
  color: var(--dark);
}
.compare span:nth-child(2) {
  color: var(--soft);
}
section + section,
details + details,
.effect + .effect {
  border-top: 1px solid var(--line);
}
summary {
  padding: 12px 0;
  cursor: pointer;
  font-weight: 600;
}
summary small {
  margin-left: 6px;
  font-weight: 400;
}
.effect {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  padding: 10px 0 10px 16px;
}
.effect b {
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
}
.mono {
  display: block;
  margin-top: 4px;
  font-size: 12px;
}
@media (max-width: 520px) {
  .compare,
  .effect {
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
  }
  .compare span:nth-child(2) {
    display: none;
  }
  .compare strong::before {
    content: '→ ';
  }
  .effect {
    padding-left: 10px;
  }
}
</style>
