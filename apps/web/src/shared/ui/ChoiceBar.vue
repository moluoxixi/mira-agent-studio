<script setup lang="ts">
defineProps<{
  label: string
  options: readonly string[]
  selected: string
}>()
const emit = defineEmits<{ select: [value: string] }>()
</script>

<template>
  <div class="choice-bar" role="group" :aria-label="label">
    <div class="choices" :class="{ four: options.length === 4 }">
      <button
        v-for="value in options"
        :key="value"
        type="button"
        :aria-pressed="selected === value"
        @click="emit('select', value)"
      >
        {{ value }}<slot :value="value" />
      </button>
    </div>
  </div>
</template>
<style scoped>
.choice-bar {
  container-type: inline-size;
  min-width: 0;
}
.choices {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px clamp(13px, 3.6cqi, 28px);
}
.choices button {
  font-size: 14px;
  font-weight: 500;
  gap: 5px;
  color: var(--text);
  min-height: 42px;
  border-bottom: 3px solid transparent;
}
.choices button:focus-visible {
  outline-offset: -3px;
}
.choices button:hover,
.choices button[aria-pressed='true'] {
  color: var(--purple);
}
.choices button[aria-pressed='true'] {
  border-color: var(--purple);
  font-weight: 600;
}
@container (max-width: 420px) {
  .choices {
    gap: 4px;
    padding: 4px;
    background: var(--surface-soft, #f6f7fa);
    border-radius: 12px;
  }
  .choices button {
    flex: 1 0 calc((100% - 8px) / 3);
    min-height: 36px;
    border: 0;
    border-radius: 8px;
    font-size: 13px;
    white-space: nowrap;
  }
  .choices.four button {
    flex-basis: calc((100% - 4px) / 2);
  }
  .choices button[aria-pressed='true'] {
    background: white;
    box-shadow: 0 1px 3px #28264e21;
  }
}
</style>
