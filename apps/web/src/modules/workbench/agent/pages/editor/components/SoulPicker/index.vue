<script setup lang="ts">
import { computed, ref } from 'vue'
import { Search } from '@lucide/vue'
import { last } from '@mira/domain/types'
import type { AgentConfig } from '@mira/contracts/agents'
import { team } from '../../../../../../../composables/useSession'
import { active } from '../../../../../../../router/navigation'
import Modal from '../../../../../../../components/Modal/index.vue'
import { starters, applyStarter } from '../../../../starters'
const props = defineProps<{ config: AgentConfig }>()
const emit = defineEmits<{ close: [] }>()
const search = ref('')
type Choice = {
  id: string
  name: string
  scope: string
  versions: { v: number; body: string }[]
  starter?: (typeof starters)[number]
}
const choices = computed<Choice[]>(() => [
  ...(team.value.prompts || []),
  ...starters.map((starter, i) => ({
    id: 'example/' + i,
    name: starter.name,
    scope: 'example',
    versions: [{ v: 1, body: starter.prompt }],
    starter,
  })),
])
const options = computed(() =>
  choices.value.filter((x) =>
    [x.name, last(x.versions).body].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()),
  ),
)
const chosen = ref(props.config.soul?.id || '')
const version = ref(props.config.soul?.v)
const item = computed(() => options.value.find((o) => o.id === chosen.value))
const body = computed(() => item.value?.versions.find((v) => v.v === version.value)?.body)
function choose(option: Choice) {
  chosen.value = option.id
  version.value = last(option.versions).v
}
function select() {
  const p = item.value
  if (!p || !body.value || !version.value) return
  props.config.prompt = body.value
  if (p.scope === 'team') props.config.soul = { id: p.id, v: version.value }
  else delete props.config.soul
  if (p.starter && !active.value) applyStarter(props.config, p.starter)
  emit('close')
}
</script>
<template>
  <Modal title="选择 Soul" :width="800" :exit="() => emit('close')">
    <div class="stack">
      <label class="search"
        ><Search /><input type="search" v-model="search" placeholder="搜索名称或正文" aria-label="搜索 Soul"
      /></label>
      <div class="choose">
        <div class="list" role="radiogroup" aria-label="可选 Soul">
          <label v-for="p in options" :key="p.id" :class="{ picked: chosen === p.id }"
            ><input
              type="radio"
              name="soul"
              :value="p.id"
              :checked="chosen === p.id"
              @change="choose(p)"
              :aria-label="p.name"
            />
            <span
              ><strong>{{ p.name }}</strong
              ><small>{{
                p.scope === 'example'
                  ? '内置示例'
                  : (p.scope === 'personal' ? '仅自己' : '团队共享') + ' · v' + last(p.versions).v
              }}</small></span
            >
          </label>
          <p v-if="!options.length" class="hint">没有匹配的 Soul。</p>
        </div>
        <div class="preview stack">
          <template v-if="item">
            <div class="row wrap">
              <h3 class="grow">{{ item.name }}</h3>
              <select v-model.number="version" v-if="item.versions.length > 1" aria-label="选择 Soul 版本">
                <option v-for="v of item.versions.slice().reverse()" :key="v.v" :value="v.v">
                  v{{ v.v }}{{ v.v === last(item.versions).v ? ' 最新' : '' }}
                </option>
              </select>
            </div>
            <pre>{{ body }}</pre>
            <p v-if="item.scope === 'personal'" class="info warn">
              个人 Soul 将复制为自定义正文，团队中的 Agent 编辑者可以看到这段内容。
            </p>
            <p v-if="item.starter && !active" class="hint">
              会补齐空白的名称、描述和示例问题。{{
                item.starter.requireLookup
                  ? '同时开启「必须有查询结果才能回答」。请另行选择只读工具或知识库。'
                  : ''
              }}
            </p>
            <p v-if="item.starter" class="info">试着问「{{ item.starter.starter }}」</p>
            <p v-if="config.prompt.trim() && config.prompt !== body" class="hint">
              确认会替换草稿里的现有正文。在线版本不受影响。
            </p>
          </template>
          <p v-else class="hint">选择一份 Soul，核对正文和版本。也可返回直接编写。</p>
        </div>
      </div>
    </div>
    <template #footer>
      <button class="secondary" @click="emit('close')">取消</button>
      <Btn class="primary" :why="!body ? '请先选择一份 Soul' : ''" @click="select">{{
        config.prompt.trim() && body !== config.prompt ? '替换当前 Soul' : '使用此 Soul'
      }}</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.search {
  width: 100%;
  max-width: none;
}
.choose {
  display: grid;
  grid-template-columns: minmax(212px, 34%) minmax(0, 1fr);
  border: 1px solid var(--line);
  border-radius: 12px;
  overflow: hidden;
}
.list,
.preview {
  overflow: auto;
  max-height: 54dvh;
  min-height: 275px;
  overflow-wrap: anywhere;
}
.list {
  padding: 9px;
  border-right: 1px solid var(--line);
  background: #fbfbfd;
}
.list label {
  display: flex;
  align-items: flex-start;
  gap: 11px;
  border-radius: 8px;
  padding: 13px;
  font-size: 14px;
  cursor: pointer;
}
.list label:hover {
  background: var(--muted);
}
.list label.picked {
  background: var(--lav);
  color: var(--dark);
}
.list input {
  flex: none;
  margin-top: 2px;
}
.list small {
  display: block;
  font-size: 12px;
  margin-top: 5px;
}
.preview {
  padding: 20px;
}
.preview select {
  width: auto;
}
.preview pre {
  white-space: pre-wrap;
  font-size: 14px;
  font-family: inherit;
  line-height: 1.85;
}
@media (max-width: 600px) {
  .choose {
    grid-template-columns: 1fr;
  }
  .list,
  .preview {
    min-height: 140px;
  }
  .list {
    max-height: 180px;
    border-right: 0;
    border-bottom: 1px solid var(--line);
  }
}
</style>
