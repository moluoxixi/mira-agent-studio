<script setup lang="ts">
import { computed, ref, shallowRef } from 'vue'
import type { CatalogTerm, TermPage, TermScope } from '@mira/contracts/catalog-maintenance'
import { can, PlatformError } from '../../../../../utils/request/platform'
import { useResourceAction } from '../../../authoring/public'
import { ResourceNotice } from '../../../authoring/ui'
import { changeTerm, listTerms } from '../../client'

const label = { enterprise: '企业定义', space: '空间别名' }
const right = (scope: TermScope) =>
  can(scope === 'enterprise' ? 'capabilities.terms' : 'capabilities.aliases')
const page = shallowRef<TermPage>()
const editing = shallowRef<{ scope: TermScope; item?: CatalogTerm }>()
const term = ref('')
const definition = ref('')
const reason = ref('')
const op = useResourceAction(
  () =>
    !!editing.value &&
    (!!reason.value ||
      term.value !== (editing.value.item?.term ?? '') ||
      definition.value !== (editing.value.item?.definition ?? '')),
)
const issue = computed(
  () => op.reason || (!term.value.trim() && '请先填写词条') || (!reason.value.trim() && '请先说明变更原因'),
)
function reset() {
  editing.value = undefined
  term.value = definition.value = reason.value = ''
}
async function load(token?: string) {
  page.value = undefined
  const result = await listTerms(token)
  op.guard()
  page.value = result
}
function refresh(token?: string) {
  if (!op.discard()) return
  reset()
  return op.run(() => load(token))
}
function edit(scope: TermScope, item?: CatalogTerm) {
  if (!right(scope) || !op.discard()) return
  reset()
  editing.value = { scope, item }
  term.value = item?.term ?? ''
  definition.value = item?.definition ?? ''
}
function close() {
  if (!op.discard()) return
  reset()
  page.value = undefined
}
function change(action: 'save' | 'retire') {
  if (!editing.value || issue.value || (action === 'save' && !definition.value.trim())) return
  const { scope, item } = editing.value
  if (!right(scope) || (action === 'retire' && item?.state !== 'active')) return
  const input = {
    term: term.value.trim(),
    scope,
    reason: reason.value.trim(),
    expectedRevision: item?.revision ?? 0,
  }
  const update = action === 'save' ? { action, definition: definition.value.trim() } : { action }
  if (
    (action === 'retire' || scope === 'enterprise') &&
    !window.confirm((action === 'save' ? '更新' : '停用') + '「' + input.term + '」的' + label[scope] + '？')
  )
    return
  return op.submit(
    async (command) => {
      try {
        await changeTerm({ ...input, ...update, ...command })
      } catch (error) {
        if (error instanceof PlatformError && [401, 403, 404].includes(error.status)) {
          page.value = undefined
          reset()
        }
        throw error
      }
      op.guard()
      reset()
      await load()
    },
    action === 'save' ? '已保存词条。' : '已停用词条，其余范围的定义不变。',
  )
}
</script>

<template>
  <div class="p-stack">
    <div class="p-row">
      <Btn class="secondary" :why="op.reason" @click="refresh()">{{
        page ? '刷新词表' : '核对业务词表'
      }}</Btn>
      <Btn v-if="page" class="secondary" :why="op.reason" @click="close">收起词表</Btn>
    </div>
    <ResourceNotice :op="op" />
    <template v-if="page">
      <div class="p-row">
        <Btn v-if="right('enterprise')" class="secondary" :why="op.reason" @click="edit('enterprise')"
          >新增企业定义</Btn
        >
        <Btn v-if="right('space')" class="secondary" :why="op.reason" @click="edit('space')"
          >新增空间别名</Btn
        >
      </div>
      <div v-if="editing && !op.busy && !op.key" class="p-stack editor">
        <strong
          >{{ label[editing.scope] }} ·
          {{ editing.item ? '修订 ' + editing.item.revision : '新词条' }}</strong
        >
        <p class="p-muted">
          {{
            editing.scope === 'enterprise' ? '企业内各空间都能看到这一定义。' : '仅影响当前空间的搜索和推荐。'
          }}
          名称相同、口径不同时保留两项并追问。保存不调用模型。
        </p>
        <div class="p-form">
          <strong v-if="editing.item">{{ term }}</strong>
          <label v-else class="p-field">词条<input v-model="term" maxlength="64" /></label>
          <label class="p-field">业务定义<input v-model="definition" maxlength="256" /></label>
          <label class="p-field">变更原因<input v-model="reason" maxlength="240" /></label>
        </div>
        <div class="p-row">
          <Btn
            class="primary"
            :why="issue || (!definition.trim() && '请先填写业务定义')"
            @click="change('save')"
          >
            {{ editing.item?.state === 'retired' ? '保存并启用' : '保存词条' }}
          </Btn>
          <Btn v-if="editing.item?.state === 'active'" class="danger" :why="issue" @click="change('retire')"
            >停用词条</Btn
          >
          <Btn class="secondary" :why="op.reason" @click="op.discard() && reset()">取消</Btn>
        </div>
      </div>
      <p v-if="!page.items.length" class="p-muted">暂无词条。新增定义后可核对企业和当前空间的用法。</p>
      <div v-for="item in page.items" :key="item.scope + '/' + item.term" class="entry">
        <div>
          <div class="p-row">
            <strong>{{ item.term }}</strong>
            <span class="p-muted">{{ label[item.scope] }} · 修订 {{ item.revision }}</span>
            <span v-if="item.ambiguous" class="p-badge">同名异义，需追问</span>
            <span v-else-if="item.state === 'retired'" class="p-muted">已停用</span>
          </div>
          <p>{{ item.definition }}</p>
        </div>
        <Btn v-if="right(item.scope)" class="secondary" :why="op.reason" @click="edit(item.scope, item)">
          编辑{{ label[item.scope] }}
        </Btn>
      </div>
      <div v-if="page.nextPageToken" class="p-row">
        <Btn class="secondary" :why="op.reason" @click="refresh(page.nextPageToken)">下一页</Btn>
      </div>
    </template>
  </div>
</template>

<style scoped>
.editor {
  padding: 14px;
  background: var(--muted);
  border-radius: 8px;
}
.entry {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding-inline-start: 12px;
  border-inline-start: 3px solid var(--line);
}
.entry:has(.p-badge) {
  border-color: var(--purple);
}
.entry > div {
  flex: 1 1 18rem;
  min-width: 0;
  overflow-wrap: anywhere;
}
.entry p {
  margin-block-start: 4px;
  color: var(--text);
}
</style>
