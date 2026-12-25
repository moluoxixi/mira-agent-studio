<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ArrowRight, Search } from '@lucide/vue'
import { searchable, providerProfile, libraryEpoch, type PolicyLibrary } from '@mira/domain/knowledge'
import type { DocumentMeta, Excerpt } from '@mira/contracts/knowledge'
import { attempt, ui } from '../../../../../composables/useUi'
import Empty from '../../../../../components/Empty/index.vue'
import { useLatest } from '../../../../../composables/useLatest'
import { searchLibrary } from '../../client'

const props = defineProps<{ library: PolicyLibrary }>()
const emit = defineEmits<{ read: [doc: DocumentMeta, version: number] }>()
const query = ref(''),
  hits = ref<Excerpt[]>()
const searchRequest = useLatest(() => [libraryEpoch(props.library), query.value].join('/'))
const busy = computed(() => (ui.pending ? '正在处理，请稍候' : ''))
const remote = computed(() => providerProfile(props.library).id !== 'mira')
function documentOf(hit: Excerpt) {
  if (props.library.knowledgeAccess !== 'read' || !hit.origin?.doc) return
  return props.library.documents?.find((doc) => doc.id === hit.origin!.doc)
}
function openHit(hit: Excerpt) {
  const doc = documentOf(hit)
  if (doc) emit('read', doc, hit.origin?.version || doc.v)
}
watch(
  [query, () => libraryEpoch(props.library)],
  () => {
    hits.value = undefined
  },
  { flush: 'sync' },
)
const searchWhy = computed(
  () =>
    busy.value ||
    (props.library.sourceState && props.library.sourceState !== 'active'
      ? '原库未联验或已暂停，请到原库接入完成双方核对'
      : !searchable(props.library.knowledgeAccess)
        ? '当前没有检索权限，请管理员授权检索'
        : !query.value.trim()
          ? '请先输入问题'
          : !props.library.enabled || !props.library.allowed.length
            ? '请管理员先授权检索'
            : ''),
)
async function search() {
  if (searchWhy.value) return
  const active = searchRequest.begin()
  const results = await attempt(() => searchLibrary(props.library.id, query.value))
  if (active() && results) hits.value = results
}
</script>
<template>
  <Empty
    v-if="library.knowledgeAccess === 'discover'"
    title="只能查看知识库信息"
    detail="文档列表、原文和检索片段均未授权。请联系知识库管理员按需要开放检索或原文权限。"
  />
  <template v-else>
    <div class="row wrap">
      <input
        class="grow"
        v-model="query"
        maxlength="5000"
        @keydown.enter="search"
        placeholder="输入实际业务问题，如交接记录需要哪些信息？"
        aria-label="检索问题"
      />
      <Btn class="primary" @click="search" :why="searchWhy"><Search />检索</Btn>
    </div>
    <div v-if="hits" class="stack">
      <p class="hint">
        命中 {{ hits.length }} 段 · 按相关性排序{{ remote ? ' · 已调用外部检索' : ' · 未调用生成模型' }}
      </p>
      <div class="web-card stack small" v-for="(hit, i) in hits" :key="i">
        <div class="row wrap">
          <strong class="grow"
            >{{ i + 1 }}.
            {{ library.documents?.find((d) => d.id === hit.origin?.doc)?.name || hit.name }}</strong
          >
          <button class="text-btn" v-if="documentOf(hit)" @click="openHit(hit)">
            查看原文<ArrowRight />
          </button>
        </div>
        <small
          >{{ hit.origin?.version ? 'v' + hit.origin.version : '来源未提供可验证版本'
          }}{{ hit.origin?.part ? ' · 片段 ' + hit.origin.part : ''
          }}<template v-if="remote && hit.score"> · 来源评分 {{ Number(hit.score.toPrecision(4)) }}</template
          ><template v-else-if="!remote"> · 本地全文检索</template></small
        >
        <p class="excerpt">{{ hit.text }}</p>
      </div>
      <Empty
        v-if="!hits.length"
        title="未找到相关片段"
        detail="请尝试具体关键词，并检查文档是否已生效、允许检索且在你的授权范围内。"
      />
    </div>
  </template>
</template>
<style scoped>
.excerpt {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.web-card .hint {
  margin-top: 5px;
}
</style>
