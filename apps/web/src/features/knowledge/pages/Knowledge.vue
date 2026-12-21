<script setup lang="ts">
import { searchable, libraryLevels } from '@mira/domain/knowledge'
import IndexManager from '../components/IndexManager.vue'
import RemoteDocuments from '../components/RemoteDocuments.vue'
import PlatformLibrary from '../components/PlatformLibrary.vue'
import SourceChange from '../components/SourceChange.vue'
import LibraryAudience from '../components/LibraryAudience.vue'
import PolicyDocPanel from '../components/PolicyDocPanel.vue'
import PolicyDocGrants from '../components/PolicyDocGrants.vue'
import LibrarySettings from '../components/LibrarySettings.vue'
import { computed, ref, watch } from 'vue'

import { team, state, current, admin } from '../../../app/studio'
import type { DocumentMeta } from '@mira/contracts/knowledge'
import LibraryDocuments from '../components/LibraryDocuments.vue'
import LibrarySearch from '../components/LibrarySearch.vue'
import DocumentReader from '../components/DocumentReader.vue'
import CreateLibrary from '../components/CreateLibrary.vue'
import ChoiceBar from '../../../shared/ui/ChoiceBar.vue'
import { useLibraries } from '../composables/useLibraries'
import { useLibraryAccess } from '../composables/useLibraryAccess'
const {
  libraries,
  selected,
  library,
  controlled,
  status,
  canRead,
  maintain,
  organize,
  tabs,
  bound,
  accessStamp,
} = useLibraries()

const creating = ref(false)
const preview = ref<{ doc?: DocumentMeta; version?: number; folder?: string }>()
function initialTab() {
  if (library.value?.sourceState === 'pending') return '原库接入'
  if (canRead.value) return '文档'
  if (library.value && state.value.libraryPlatform?.canManage && !searchable(library.value?.knowledgeAccess))
    return '权限与设置'
  return '检索测试'
}
const tab = ref(initialTab())
function read(doc: DocumentMeta, v?: number) {
  if (canRead.value) preview.value = { doc, version: v || doc.v }
}
function clear() {
  preview.value = undefined
  creating.value = false
}
function pick(id: string) {
  clear()
  selected.value = id
  tab.value = initialTab()
}
const panelVersion = useLibraryAccess({ accessStamp, library, tab, selected, clear })
const previewKey = computed(() => accessStamp.value + '/' + panelVersion.value)
watch(accessStamp, () => {
  clear()
  if (!library.value && libraries.value.length) pick(libraries.value[0].id)
  else if (!tabs.value.includes(tab.value)) tab.value = initialTab()
})
watch(
  () => libraries.value.map((s) => s.id).join('/'),
  () => {
    if (!library.value && libraries.value[0]) pick(libraries.value[0].id)
  },
)
watch(
  current,
  () => {
    const [, id, section] = current.value.split('/')
    if (id && libraries.value.some((s) => s.id === id)) {
      pick(id)
      tab.value = section === 'issues' ? '复核待办' : '制度与核验'
    } else if (section === 'issues') tab.value = '复核待办'
  },
  { immediate: true },
)
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>知识库</h1>
      <p v-if="library">
        {{ library.description }} · {{ status(library) }} ·
        {{ libraryLevels[library.knowledgeAccess || 'none'] }}
      </p>
      <p v-else>当前团队 · {{ team.name }}</p>
    </div>
    <div v-if="library" class="row wrap">
      <small
        >{{ library.name }} ·
        {{ library.type === 'external' ? '知识检索 API' : library.remoteIndex ? 'RAGFlow' : '本地索引'
        }}{{ library.homeTeam ? ' · 只读' : '' }}</small
      >
    </div>
  </header>
  <PolicyDocPanel
    v-if="!library && (tab === '原库接入' || tab === '复核待办')"
    :area="tab"
    :key="previewKey"
  />
  <PlatformLibrary v-else-if="!library" @create="creating = true" @linked="pick" @legacy="tab = '原库接入'" />
  <div v-else class="stack library-main">
    <ChoiceBar label="知识库内容" :options="tabs" :selected="tab" @select="tab = $event" />
    <p v-if="library.sourceState" class="info">
      原库状态 · {{ status(library) }}。每次查阅同时核对原库与当前团队授权。
    </p>
    <p v-else-if="library.policy?.formal && tab === '文档'" class="info">
      新稿需经审批并到达生效时间才能用于检索。请在「制度与核验」查看各版本状态。
    </p>
    <RemoteDocuments
      v-if="tab === '文档' && library.type === 'ragflow'"
      :library="library"
      :key="previewKey"
    />

    <LibraryDocuments
      v-else-if="tab === '文档'"
      :key="[team.id, state.me.id, library.id].join('/')"
      :library="library"
      :organize="!!organize"
      :maintain="!!maintain"
      :controlled="controlled"
      @read="read"
      @create="preview = { folder: $event }"
    />
    <template v-else-if="tab === '权限与设置' && admin && !library.homeTeam">
      <section class="web-card stack">
        <div class="row wrap">
          <h2 class="grow">{{ library.name }}</h2>
          <small>本团队有 {{ bound }} 个草稿引用</small>
        </div>
        <p class="hint">
          {{
            library.type === 'external' || library.type === 'ragflow'
              ? '整库检索。Mira 管理查询名单，无法按文件区分权限。请先让资料负责人确认授权范围。'
              : '由 Mira 管理文件和版本，支持按人员、岗位和文档授权。'
          }}
        </p>
        <PolicyDocGrants v-if="controlled" :library="library" :key="previewKey" />
        <LibrarySettings
          v-else-if="
            (library.type !== 'ragflow' && library.type !== 'external') || state.libraryPlatform?.canManage
          "
          :library="library"
          :key="previewKey"
          @changed="pick(selected)"
        />
      </section>
      <IndexManager
        v-if="state.libraryPlatform?.canManage && organize && !controlled"
        :library="library"
        :key="previewKey"
      />
      <LibraryAudience
        v-if="state.libraryPlatform?.canManage && !library.sourceState"
        :library="library"
        :key="previewKey"
      />
      <SourceChange
        v-if="state.libraryPlatform?.canManage && !library.sourceState"
        :key="'source/' + previewKey"
        :library="library"
        @changed="pick"
      />
    </template>

    <LibrarySearch v-else-if="tab === '检索测试'" :key="previewKey" :library="library" @read="read" />
    <PolicyDocPanel v-else :library="library" :area="tab" :key="previewKey" />
  </div>

  <CreateLibrary v-if="creating && !library" @close="clear" @created="pick" />
  <DocumentReader
    v-if="library && preview && canRead"
    :key="previewKey"
    :library="library"
    :target="preview"
    :maintain="!!maintain"
    :controlled="controlled"
    @close="clear"
    @changed="clear"
  />
</template>
<style scoped>
.page-head.web-header {
  margin-bottom: 24px;
}
.library-main {
  min-width: 0;
}
.web-card .hint {
  margin-top: 5px;
}
</style>
