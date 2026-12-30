<script setup lang="ts">
import { NInput } from 'naive-ui'
import BaseSelect from '../../../../../components/BaseSelect/index.vue'
import { computed, ref, watch } from 'vue'
import { Search } from '@lucide/vue'
import type {
  CapabilityDescription,
  CapabilityKind,
  CapabilityPath,
  SearchQuery,
} from '@mira/contracts/capabilities'
import { can } from '../../../../../utils/request/platform'
import { go } from '../../../../../router/navigation'
import { useCapabilitySearch } from '../../composables/useCapabilitySearch'
import DescriptionReview from '../DescriptionReview/index.vue'

const props = defineProps<{
  purpose: SearchQuery['purpose']
  kind?: CapabilityKind
  initial?: string
  select?: (item: CapabilityDescription, keep: () => boolean) => Promise<string>
  selectLabel?: string
}>()
const kinds: Record<CapabilityKind, string> = {
  skill: '技能',
  soul: 'Soul 角色',
  knowledge: '知识来源',
  agent: '助手',
  tool: '业务工具',
  service: '工具服务',
}
const paths: Record<CapabilityPath, string> = {
  local: '本空间发布',
  copy: '独立副本',
  reference: '受控引用',
  shared: '共享原版',
  deployment: '获准部署',
  knowledge: '知识来源',
  gateway: '网关登记',
}
const filter = ref<CapabilityKind | ''>('')
const source = ref(''),
  status = ref('')
const {
  query,
  page,
  pages,
  reason,
  busy,
  retry,
  error,
  notice,
  blocked,
  target,
  search,
  inspect,
  choose,
  changed,
  unavailable,
} = useCapabilitySearch(
  () => props.purpose,
  () => props.kind ?? filter.value,
)
if (props.initial) query.value = props.initial
const title = computed(() =>
  props.kind === 'skill'
    ? '搜索能力目录中的技能'
    : props.kind === 'tool'
      ? '搜索能力目录中的工具'
      : '查找能力',
)
const origin = (item: CapabilityDescription) =>
  item.ref.kind === 'tool' ? item.ref.serviceId : paths[item.access.path]
const state = (item: CapabilityDescription) =>
  item.access.bind ? '可绑定' : item.access.request ? '可申请' : '仅查看'
const sources = computed(() => [...new Set(page.value?.items.map(origin))])
const items = computed(
  () =>
    page.value?.items.filter(
      (row) =>
        (!source.value || source.value === origin(row)) && (!status.value || state(row) === status.value),
    ) ?? [],
)
const disabled = computed(
  () => (blocked.value && '请先完成描述修改或收起复核') || (busy.value && '正在核对结果，请等待完成'),
)
watch(page, () => {
  source.value = status.value = ''
})
watch([source, status], () => {
  target.value = undefined
})
async function receive(item: CapabilityDescription) {
  const current = await inspect(item)
  if (current?.access.request && can('catalog.list') && 'itemId' in current.ref)
    go('catalog/in/' + current.ref.itemId + '/' + current.ref.version)
}
</script>

<template>
  <section v-if="can('capabilities.search')" class="p-panel p-stack capability-search" :aria-label="title">
    <h2>{{ title }}</h2>
    <p v-if="kind === 'tool' && purpose === 'browse'" class="p-muted">
      仅搜索能力目录已收录且你可见的工具。仓储网关的授权清单可在本页下方查看。
    </p>
    <template v-if="can('capabilities.describe')">
      <div class="p-row">
        <label class="p-field search-input"
          >业务目的或资源标识
          <NInput
            v-model:value="query"
            :readonly="blocked"
            maxlength="200"
            placeholder="例如门店现货、可用库存"
            @keydown.enter.prevent="search()"
          />
        </label>
        <label v-if="!kind && !blocked" class="p-field"
          >类型
          <BaseSelect
            v-model:value="filter"
            :options="[
              { value: '', label: '全部类型' },
              ...Object.entries(kinds).map(([key, label]) => ({ value: key, label })),
            ]"
          />
        </label>
        <Btn type="primary" :why="reason" @click="search()"><Search :size="15" aria-hidden="true" />搜索</Btn>
      </div>
      <p v-if="busy" role="status" class="p-muted">正在核对当前空间和版本权限…</p>
      <p v-if="error" role="alert" class="p-error">{{ error }}</p>
      <Btn v-if="retry" :why="reason" @click="search('retry')">按原请求重试</Btn>
      <template v-if="page">
        <div class="p-row">
          <strong role="status"
            >{{ page.coverage === 'partial' ? '已找到' : '共' }} {{ page.total }} 项 · 第
            {{ pages.length }} 页</strong
          >
          <span v-if="page.coverage === 'partial'" class="p-badge">部分覆盖</span>
        </div>
        <p v-if="page.coverage === 'partial'" class="p-muted">
          本次仅查到部分获准来源，未列出不代表没有匹配。请稍后重新搜索。
        </p>
        <p v-for="(question, n) in page.questions" :key="n" class="p-muted">{{ question }}</p>
        <p v-if="!page.items.length" class="p-muted">未找到符合条件的可见能力，请换个业务用语或资源标识。</p>
        <div v-else-if="!blocked" class="p-row">
          <label class="p-field"
            >本页可用状态<BaseSelect
              v-model:value="status"
              :options="[
                { value: '', label: '全部' },
                { value: '可绑定', label: '可绑定' },
                { value: '可申请', label: '可申请' },
                { value: '仅查看', label: '仅查看' },
              ]"
          /></label>
          <label v-if="sources.length > 1" class="p-field"
            >本页来源<BaseSelect
              v-model:value="source"
              :options="[
                { value: '', label: '全部' },
                ...sources.map((name) => ({ value: name, label: name })),
              ]"
          /></label>
        </div>
        <p v-if="page.items.length && !items.length" class="p-muted">本页没有符合筛选条件的结果。</p>
        <article v-for="item in items" :key="item.capabilityId" class="p-stack result">
          <div class="p-between p-row">
            <strong>{{ item.description.title }} · v{{ item.ref.version }}</strong>
            <span class="p-badge">{{ state(item) }}</span>
          </div>
          <p class="p-muted">
            {{ kinds[item.ref.kind] }} · {{ origin(item)
            }}{{
              item.definition.title !== item.description.title
                ? ' · 原名称「' + item.definition.title + '」'
                : ''
            }}
          </p>
          <p v-if="item.definition.action">
            {{ item.definition.effect === 'write' ? '写入' : '只读' }} · {{ item.definition.action }} ·
            返回字段 {{ item.definition.fields?.join('、') }}
          </p>
          <div class="p-row">
            <Btn :why="disabled" @click="inspect(item)">核对详情</Btn>
            <Btn
              v-if="select && item.access.bind"
              type="primary"
              :why="disabled"
              @click="choose(item, select)"
              >{{ selectLabel || '选用此版' }}</Btn
            >
            <Btn
              v-if="item.access.request && 'itemId' in item.ref && can('catalog.list')"
              :why="disabled"
              @click="receive(item)"
            >
              {{ item.access.copy ? '核对复制范围' : '核对接收许可' }}
            </Btn>
          </div>
          <template v-if="target?.capabilityId === item.capabilityId">
            <p role="status">
              {{ notice || '已核对当前版本和权限。' }} · {{ paths[target.access.path] }} · 说明修订
              {{ target.description.revision }}
            </p>
            <p v-if="target.access.path === 'gateway' && target.access.request" class="p-muted">
              请向工具管理员申请在当前空间绑定「{{ target.description.title }}」第
              {{ target.ref.version }} 版，获准后重新搜索。
            </p>
            <p v-if="target.access.request && 'itemId' in target.ref && !can('catalog.list')" class="p-muted">
              请联系空间管理员申请资源接收权限。
            </p>
            <DescriptionReview
              v-if="
                ['local', 'copy', 'knowledge', 'gateway'].includes(item.access.path) &&
                !('itemId' in item.ref)
              "
              :key="item.capabilityId"
              :target="target.ref"
              @changed="changed"
              @unavailable="unavailable"
              @protected="blocked = $event"
            />
          </template>
        </article>
        <div class="p-row" v-if="pages.length > 1 || page.next">
          <Btn
            :why="disabled || (pages.length === 1 && '已经是第一页，下一页可返回')"
            @click="search('previous')"
            >上一页</Btn
          >
          <Btn :why="disabled || (!page.next && '已经是最后一页，重新搜索可查看更新')" @click="search('next')"
            >下一页</Btn
          >
        </div>
      </template>
    </template>
    <p v-else class="p-muted">请先申请能力摘要查看权限，获准后重新进入资源广场。</p>
  </section>
</template>

<style scoped>
.capability-search {
  overflow-wrap: anywhere;
}
.capability-search .p-row {
  align-items: end;
}
.search-input {
  flex: 1 1 16rem;
  min-width: 0;
}
.result {
  border-block-start: 1px solid var(--border);
  padding-block-start: 0.8rem;
}
</style>
