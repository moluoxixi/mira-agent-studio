<script setup lang="ts">
import { NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, ref } from 'vue'
import { Plus, RefreshCw, Download, GitCompare } from '@lucide/vue'
import { can } from '../../../../../utils/request/platform'
import { go } from '../../../../../router/navigation'
import { ResourceNotice } from '../../../authoring/ui'
import type { AssetDesk } from '../../composables/useAssetDesk'
import { distributionIssue } from '../../assets'

const { desk, publishIssue } = defineProps<{ desk: AssetDesk; publishIssue?: string }>()
const title = computed({ get: () => desk.title, set: (value) => desk.setTitle(value) })
const before = computed({ get: () => desk.before, set: (value) => desk.setBefore(value) })
const keyword = ref('')
const filtered = computed(() =>
  desk.shelf.filter((item) => item.title.toLowerCase().includes(keyword.value.trim().toLowerCase())),
)
const domain = desk.kind + 's.'
const name = desk.kind === 'skill' ? '技能' : '角色'
const pristine = computed(() => desk.op.reason || (desk.changed && '请先保存当前修改，或重新打开已保存版本'))
const distribution = computed(() => desk.selected && distributionIssue(desk.selected))
function distribute() {
  const row = desk.selected
  if (!row || pristine.value || distribution.value || row.state !== 'published') return
  go('catalog/' + desk.kind + '/' + row.id + '/' + row.revision)
}
function selectVersion(target: number) {
  if (target === desk.selected?.revision) return
  const row = desk.items.find((a) => a.id === desk.selected?.id && a.revision === target)
  if (row) desk.open(row)
}
</script>
<template>
  <ResourceNotice :op="desk.op" />
  <div class="desk">
    <aside class="p-panel p-stack">
      <div class="p-row p-between">
        <h2>{{ name }}清单</h2>
        <div class="p-row">
          <Btn :why="desk.op.reason" aria-label="刷新版本" @click="desk.refresh"
            ><RefreshCw :size="15" aria-hidden="true"
          /></Btn>
          <Btn
            v-if="can(domain + 'save') || (desk.kind === 'soul' && can('souls.import'))"
            type="primary"
            :why="desk.op.reason"
            @click="desk.open()"
            ><Plus :size="15" aria-hidden="true" />新建</Btn
          >
        </div>
      </div>
      <NInput
        v-if="desk.shelf.length"
        v-model:value="keyword"
        :placeholder="'筛选' + name + '清单'"
        :input-props="{ type: 'search', 'aria-label': '按名称筛选' + name + '清单' }"
      />
      <p v-if="!filtered.length && !desk.op.busy" class="p-muted">
        {{ keyword ? '没有匹配的名称，请调整搜索词。' : '当前空间还没有可见的' + name + '。' }}
      </p>
      <Btn
        text
        v-for="entry in filtered"
        :key="entry.id"
        class="record"
        :aria-pressed="entry.id === desk.selected?.id"
        :why="desk.op.reason"
        @click="desk.open(entry)"
      >
        <strong>{{ entry.title }}</strong>
        <span
          >{{ entry.state === 'draft' ? '草稿修订' : '已发布版本' }} {{ entry.revision }} ·
          {{ entry.author }}</span
        >
      </Btn>
    </aside>
    <section class="p-panel p-stack main">
      <div v-if="desk.selected" class="p-row p-between">
        <h2>{{ desk.selected.title }}</h2>
        <span class="p-badge"
          >{{ desk.selected.imported ? '独立副本 · ' : ''
          }}{{ desk.selected.state === 'published' ? '已发布' : '草稿' }} · {{ desk.selected.revision }}</span
        >
      </div>
      <h2 v-else-if="desk.active">新建{{ name }}</h2>
      <div v-if="desk.selected" class="p-row">
        <label class="p-row"
          >查看版本
          <BaseSelect
            :value="desk.selected.revision"
            @update:value="selectVersion"
            :options="[
              ...(desk.latest?.state === 'draft'
                ? [{ value: desk.latest.revision, label: '草稿修订 ' + desk.latest.revision }]
                : []),
              ...desk.versions.map((v) => ({ value: v.revision, label: '版本 ' + v.revision })),
            ]"
          />
        </label>
        <Btn
          v-if="desk.eligible && can(domain + 'export') && desk.selected.state === 'published'"
          :why="pristine"
          @click="desk.exportVersion"
          ><Download :size="16" aria-hidden="true" />导出此版本</Btn
        >
        <Btn
          v-if="
            desk.owner &&
            desk.selected.state === 'published' &&
            can('catalog.list') &&
            can('catalog.submit') &&
            can(domain + 'grant')
          "
          :why="distribution || pristine"
          @click="distribute"
          >分发此版本</Btn
        >
        <Btn
          v-if="desk.owner && desk.selected.state === 'draft' && can(domain + 'publish')"
          :why="pristine || (!desk.active && '请先核对草稿内容并开通读取权限') || publishIssue"
          @click="desk.publish"
          >发布此修订</Btn
        >
      </div>
      <details v-if="desk.selected" class="meta">
        <summary>版本标识与摘要</summary>
        <p>{{ desk.selected.id }}</p>
        <code>{{ desk.selected.digest }}</code>
      </details>
      <section
        v-if="desk.selected?.state === 'published' && desk.previous.length && desk.canCompare"
        class="comparison"
      >
        <div class="p-row">
          <label class="p-row"
            >对比版本<BaseSelect
              v-model:value="before"
              :options="
                desk.previous.map((entry) => ({ value: entry.revision, label: '版本 ' + entry.revision }))
              "
          /></label>
          <span>→ 版本 {{ desk.selected.revision }}</span>
          <Btn :why="pristine" @click="desk.compare"
            ><GitCompare :size="15" aria-hidden="true" />核对差异</Btn
          >
        </div>
        <div v-if="desk.diff" class="result" aria-live="polite">
          <p v-if="!desk.diff.changed.length && !desk.diff.removed.length">两个版本的内容一致。</p>
          <p v-for="file in desk.diff.changed" :key="file">新增或修改 · {{ file }}</p>
          <p v-for="file in desk.diff.removed" :key="file">已删除 · {{ file }}</p>
        </div>
      </section>
      <p v-if="desk.selected && !desk.active && !desk.op.busy" class="p-muted">
        只能查看版本信息。正文仅供已获读取授权的作者打开。
      </p>
      <template v-if="desk.active">
        <p v-if="desk.readonly" class="p-muted">此版本只读。请打开最新修订并确认编辑权限。</p>
        <p v-else-if="desk.selected?.state === 'published'" class="p-muted">
          修改后将保存为独立草稿，已发布内容保持不变。
        </p>
        <label class="p-field"
          >{{ name }}名称{{ desk.readonly ? '' : '（必填）'
          }}<NInput
            v-model:value="title"
            maxlength="100"
            :readonly="desk.readonly || !!desk.op.reason"
            :placeholder="desk.kind === 'skill' ? '如 库存台账校验' : '如 门店复核员'"
            :input-props="{ required: !desk.readonly }"
        /></label>
        <slot />
      </template>
    </section>
  </div>
</template>
<style scoped>
.desk {
  display: grid;
  grid-template-columns: minmax(225px, 26%) minmax(0, 1fr);
  gap: 18px;
  align-items: start;
}
:deep(.record) {
  display: flex;
  flex-direction: column;
  white-space: normal;
  align-items: start;
  text-align: left;
  gap: 4px;
  overflow-wrap: anywhere;
  background: var(--muted);
  padding: 12px;
  height: auto;
  border-radius: 9px;
}
.record span {
  font-size: 12px;
  font-weight: 450;
  color: var(--text);
}
:deep(.record[aria-pressed='true']) {
  background: var(--lav);
  color: var(--dark);
}
.main {
  min-width: 0;
}
.meta {
  font-size: 13px;
  color: var(--text);
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
}
.comparison {
  background: var(--muted);
  padding: 12px;
  border-radius: 10px;
}
.result {
  padding-top: 12px;
  overflow-wrap: anywhere;
}
@media (max-width: 880px) {
  .desk {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
