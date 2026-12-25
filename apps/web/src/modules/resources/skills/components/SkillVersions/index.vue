<script setup lang="ts">
import type { Skill } from '@mira/contracts/skills'
import { dateTime } from '../../../../../utils/time'
import Modal from '../../../../../components/Modal/index.vue'
defineProps<{ skill: Skill; current: number; bindings: string[]; readable: boolean; issue: string }>()
defineEmits<{ close: []; select: [v: number] }>()
</script>
<template>
  <Modal title="版本与引用" :width="650" :exit="() => $emit('close')">
    <div class="stack">
      <h3>{{ bindings.length }} 个 Agent 引用</h3>
      <p v-if="!bindings.length" class="hint">还没有 Agent 绑定此技能。</p>
      <p v-for="b in bindings" :key="b" class="hint">{{ b }}</p>
      <p class="info">发布不会更改已有绑定。需要升级时，在 Agent 草稿中切换版本并重新试跑。</p>
      <h3>发布记录</h3>
      <div v-for="v of skill.versions.slice().reverse()" :key="v.v" class="row record">
        <div class="grow stack small">
          <div class="row wrap">
            <strong>v{{ v.v }}</strong
            ><small>{{ dateTime(v.at) }} · {{ v.by }}</small>
          </div>
          <p v-if="readable" class="hint">{{ v.note || v.description || '未填写版本说明' }}</p>
          <details v-if="readable && v.origin" class="hint">
            <summary>{{ v.origin }}</summary>
            {{ v.checksum }}
          </details>
        </div>
        <small v-if="v.v === current">当前查看</small
        ><Btn v-else-if="readable" class="secondary sm" :why="issue" @click="$emit('select', v.v)"
          >查看文件</Btn
        >
      </div>
    </div>
  </Modal>
</template>
<style scoped>
.record {
  overflow-wrap: anywhere;
  border-top: 1px solid var(--line);
  padding-top: 15px;
}
.grow {
  min-width: 0;
}
</style>
