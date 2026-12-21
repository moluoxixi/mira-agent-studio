<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowLeftRight } from '@lucide/vue'
import type { SourceReview } from '@mira/contracts/knowledge'
import type { Service } from '@mira/contracts/mcp'
import { act, api, attempt, state, team, ui } from '../../../app/studio'
import { useLatest } from '../../../shared/composables/useLatest'
import Modal from '../../../shared/ui/Modal.vue'
import { ConnectionLink } from '../../connections/ui'

const props = defineProps<{ library: Service }>()
const emit = defineEmits<{ changed: [id: string] }>()
const review = ref<SourceReview>()
const mode = ref<'external' | 'restore' | 'empty'>('external')
const source = ref(''),
  name = ref(''),
  archive = ref(''),
  confirmed = ref(false)
const choices = computed(() =>
  state.value.sources.filter(
    (s) =>
      (s.type === 'ragflow' || s.type === 'external') && !s.allowIndexing && s.id !== props.library.source,
  ),
)
const selected = computed(() => choices.value.find((s) => s.id === source.value))
const fresh = useLatest(() =>
  [team.value.id, props.library.id, props.library.at, props.library.policy?.revision].join('/'),
)
const busy = computed(() => (ui.pending ? '正在核对资料，请稍候' : ''))
const missing = computed(
  () =>
    busy.value ||
    review.value?.reason ||
    (mode.value === 'external' && !selected.value
      ? '请先选择另一项已登记的外部来源'
      : mode.value === 'restore' && !archive.value
        ? '请选择已封存的自建库'
        : mode.value === 'empty' && !name.value.trim()
          ? '请填写新库名称'
          : !confirmed.value
            ? '请先阅读影响并勾选确认'
            : ''),
)
watch([mode, source, name, archive], () => (confirmed.value = false), { flush: 'sync' })
async function open() {
  const active = fresh.begin()
  const response = await attempt(() =>
    api<SourceReview>('knowledge', { op: 'sourceReview', team: team.value.id, id: props.library.id }),
  )
  if (!response || !active()) return
  review.value = response
  mode.value = choices.value.length ? 'external' : response.archives.length ? 'restore' : 'empty'
  source.value = ''
  name.value = ''
  archive.value = ''
  confirmed.value = false
}
function close() {
  if (!ui.pending) review.value = undefined
}
async function replace() {
  if (!review.value || missing.value) return
  const id = await act(
    {
      op: 'kb.replace',
      id: props.library.id,
      stamp: review.value.stamp,
      mode: mode.value,
      name: name.value,
      source: source.value,
      sourceAt: selected.value?.at,
      confirmed: confirmed.value,
      archive: archive.value,
    },
    '平台知识库已更换，原授权已撤销。请复核人员和 Agent 绑定。',
  )
  if (id) {
    review.value = undefined
    emit('changed', id)
  } else confirmed.value = false
}
</script>
<template>
  <section class="web-card stack small">
    <div class="row wrap">
      <h3 class="grow">全平台知识来源</h3>
      <Btn class="secondary sm" :why="busy" @click="open"><ArrowLeftRight />更换来源</Btn>
    </div>
    <p class="hint">更换会撤销原访问范围，所有团队都受影响。只想换检索引擎时，请使用「切换检索」。</p>
  </section>
  <Modal v-if="review" title="更换全平台知识来源" :width="650" :exit="close">
    <div class="stack changes">
      <strong>当前 · {{ library.name }}</strong>
      <p>
        {{
          review.documents === undefined
            ? '断开后不改动外部文件。'
            : '将封存 ' + review.documents + ' 份文档及全部版本，可稍后恢复。'
        }}
        原授权涉及 {{ review.grants }} 项人员或岗位。旧 Agent 将停止使用这批资料。
      </p>
      <section v-for="item in review.affected" :key="item.team" class="refs">
        <strong>{{ item.name }}</strong>
        <p class="hint">引用的 Agent · {{ item.agents.join('、') || '无' }}</p>
        <p v-if="item.employees.length" class="hint">数字员工 · {{ item.employees.join('、') }}</p>
      </section>
      <p class="info warn" role="alert" v-if="review.reason">{{ review.reason }}</p>
      <template v-else>
        <label class="field"
          ><span>新来源</span
          ><select v-model="mode">
            <option value="external">已有外部库 · 只读接入</option>
            <option value="empty">新建空白库 · 在 Mira 维护</option>
            <option value="restore" v-if="review.archives.length">恢复封存的自建库</option>
          </select></label
        >
        <template v-if="mode === 'external'">
          <label v-if="choices.length" class="field"
            ><span>已登记的来源</span
            ><select v-model="source">
              <option value="">请选择连接</option>
              <option v-for="entry in choices" :key="entry.id" :value="entry.id">
                {{ entry.name }} · {{ entry.type === 'external' ? '知识检索 API' : 'RAGFlow' }}
              </option>
            </select></label
          >
          <p v-else>暂时没有其他可接入的来源。<ConnectionLink compact /></p>
          <p class="info warn">
            Mira
            只能决定谁可发起查询。获准的人可以检索这个来源中的全部资料，包括以后新增的文件。请先让资料负责人确认共享范围。
          </p>
        </template>
        <label v-if="mode === 'empty'" class="field"
          ><span>新库名称</span><input maxlength="40" v-model="name"
        /></label>
        <label v-if="mode === 'restore'" class="field"
          ><span>已封存的自建库</span
          ><select v-model="archive">
            <option value="">请选择</option>
            <option v-for="old in review.archives" :value="old.id" :key="old.id">
              {{ old.name }} · {{ old.count }} 份文档
            </option>
          </select></label
        >
        <label class="web-check"
          ><input type="checkbox" v-model="confirmed" />我确认更换会影响所有团队。{{
            mode === 'empty' ? '新库初始仅我可管理。' : '更换后所有人都须重新授权。'
          }}旧 Agent 需重新绑定并发布。</label
        >
      </template>
    </div>
    <template #footer>
      <button class="secondary" @click="close">取消</button>
      <Btn class="primary" :why="missing" @click="replace">确认更换</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.changes {
  overflow-wrap: anywhere;
}
.refs {
  border-left: 3px solid var(--line);
  padding-left: 13px;
}
.refs p {
  margin: 4px 0 0;
}
</style>
