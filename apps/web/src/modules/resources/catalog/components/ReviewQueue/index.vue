<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import type { ReviewFilter, ReviewPage } from '@mira/contracts/catalog-maintenance'
import { PlatformError } from '../../../../../utils/request/platform'
import { useResourceAction } from '../../../authoring/public'
import { ResourceNotice } from '../../../authoring/ui'
import { changeDescription, pendingDescriptions } from '../../client'

const filters = { all: '全部本地来源', skill: '技能', soul: '角色', agent: '助手', knowledge: '知识来源' }
const page = shallowRef<ReviewPage>()
const filter = shallowRef<ReviewFilter>({ mine: false, kind: 'all' })
const selected = ref<string[]>([])
const reason = ref('')
const result = ref('')
const op = useResourceAction(() => !!(selected.value.length || reason.value))
const chosen = computed(
  () => page.value?.items.filter((row) => selected.value.includes(row.capabilityId)) ?? [],
)
const blocked = computed(
  () =>
    op.reason ||
    (filter.value.mine && '自己的修改须由其他有权人员复核') ||
    (!chosen.value.length && '先选择要复核的描述') ||
    (!reason.value.trim() && '填写复核意见后再提交'),
)
function reset() {
  page.value = undefined
  selected.value = []
  reason.value = result.value = ''
}
function close() {
  if (op.discard()) reset()
}
function refresh(next: ReviewFilter = filter.value, pageToken?: string) {
  if (!op.discard()) return
  reset()
  filter.value = next
  return op.run(async () => {
    const current = await pendingDescriptions(next, pageToken)
    op.guard()
    page.value = current
  })
}
function narrow(event: Event) {
  const element = event.target as HTMLSelectElement
  const kind = element.value as ReviewFilter['kind']
  element.value = filter.value.kind
  return refresh({ ...filter.value, kind })
}
function decide(action: 'approve' | 'reject') {
  if (blocked.value) return
  const verb = action === 'approve' ? '核准' : '退回'
  const rows = chosen.value
  if (!window.confirm('逐项' + verb + '所选 ' + rows.length + ' 条描述？每条都要重新核对来源与权限。')) return
  const note = reason.value.trim()
  let position = 0,
    success = 0,
    denied = 0,
    conflicts = 0
  reset()
  // 仅中断项按原号查回执，后面的条目仍是首次提交。
  return op.submit(async ({ requestId, lookupOnly }) => {
    const interrupted = lookupOnly ? position : -1
    for (; position < rows.length; position++) {
      op.guard()
      const { ref, sourceRevision, revision: expectedRevision } = rows[position]
      try {
        await changeDescription({
          action,
          ref,
          sourceRevision,
          expectedRevision,
          reason: note,
          requestId: requestId + '-' + position,
          ...(position === interrupted && { lookupOnly: true }),
        })
        success++
      } catch (error) {
        if (!(error instanceof PlatformError) || PlatformError.uncertain(error)) throw error
        if (error.status === 403 || error.status === 404) denied++
        else if (error.status === 409) conflicts++
        else throw error
      }
      op.guard()
      result.value =
        '已' + verb + ' ' + success + ' 条，修订冲突 ' + conflicts + ' 条，权限或来源变化 ' + denied + ' 条。'
    }
  }, '本批已核对。重新打开待复核列表可查看剩余修改。')
}
</script>

<template>
  <div class="p-stack">
    <div class="p-row">
      <Btn class="secondary" :why="op.reason" @click="refresh({ mine: false, kind: filter.kind })"
        >待我复核的描述</Btn
      >
      <Btn class="secondary" :why="op.reason" @click="refresh({ mine: true, kind: filter.kind })"
        >我提交的描述</Btn
      >
      <Btn v-if="page" class="secondary" :why="op.reason" @click="close">收起清单</Btn>
    </div>
    <ResourceNotice :op="op" retry-label="按原号核对后继续本批复核" />
    <p v-if="result" role="status">{{ result }}</p>
    <template v-if="page">
      <div class="p-row">
        <h3>{{ filter.mine ? '我的待审修改' : '待我复核' }}</h3>
        <label class="p-field"
          >资源类型
          <select :value="filter.kind" @change="narrow">
            <option v-for="(label, kind) in filters" :key="kind" :value="kind">{{ label }}</option>
          </select>
        </label>
      </div>
      <p class="p-muted">仅列当前空间可核验的本地来源。工具和服务须从原资源逐项核对。</p>
      <p v-if="!page.items.length">当前范围没有待复核的描述。</p>
      <div v-for="row in page.items" :key="row.capabilityId" class="entry">
        <label>
          <input v-if="!filter.mine" type="checkbox" v-model="selected" :value="row.capabilityId" />
          <strong>{{ row.sourceTitle }} · 版本 {{ row.ref.version }}</strong>
        </label>
        <p>拟改为「{{ row.title }}」</p>
        <p class="p-muted">修订 {{ row.revision }} · {{ row.reason }}</p>
      </div>
      <div v-if="!filter.mine && page.items.length" class="p-stack">
        <p>
          已选
          {{ chosen.length }} 条。核准后仅更新对应版本的展示和检索说明，不改变调用规则或审批要求，不调用模型。
        </p>
        <label class="p-field">本批复核意见<input v-model="reason" maxlength="240" /></label>
        <div class="p-row">
          <Btn class="primary" :why="blocked" @click="decide('approve')">核准所选描述</Btn>
          <Btn class="secondary" :why="blocked" @click="decide('reject')">退回所选修改</Btn>
        </div>
      </div>
      <Btn
        v-if="page.nextPageToken"
        class="secondary"
        :why="op.reason"
        @click="refresh(filter, page.nextPageToken)"
        >下一页待复核描述</Btn
      >
    </template>
  </div>
</template>

<style scoped>
.entry {
  border-inline-start: 3px solid var(--line);
  padding-inline-start: 14px;
  overflow-wrap: anywhere;
}
.entry label {
  display: flex;
  align-items: center;
  gap: 8px;
}
.entry p {
  margin: 4px 0;
}
</style>
