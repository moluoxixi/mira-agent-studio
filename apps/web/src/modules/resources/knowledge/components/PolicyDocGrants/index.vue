<script setup lang="ts">
import { computed, ref } from 'vue'
import { act } from '../../../../../composables/useWorkspace'
import { team } from '../../../../../composables/useSession'
import { ui } from '../../../../../composables/useUi'
import type { Service } from '@mira/contracts/mcp'
import type { LibraryLevel } from '@mira/contracts/knowledge'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ library: Service }>()
const open = ref(false),
  scope = ref<'team' | 'selected'>('selected')
const entries = ref<Record<string, { level: LibraryLevel; docs: string[]; limited: boolean }>>({})
const query = ref('')
const people = computed(() => team.value.members.filter((m) => m.name.includes(query.value.trim())))
const busy = computed(() => (ui.pending ? '正在保存，请稍候' : ''))
const invalid = computed(
  () =>
    scope.value === 'selected' &&
    Object.values(entries.value).some((e) => e.level !== 'none' && e.limited && !e.docs.length),
)
function edit() {
  const p = props.library.policy!
  scope.value = p.scope
  query.value = ''
  entries.value = Object.fromEntries(
    team.value.members.map((m) => {
      const g = p.grants.find((g) => g.id === m.id)
      return [m.id, { level: g?.level || 'none', docs: g?.docs?.slice() || [], limited: !!g?.docs }]
    }),
  )
  open.value = true
}
async function save() {
  const grants =
    scope.value === 'team'
      ? []
      : Object.entries(entries.value)
          .filter(([, g]) => g.level !== 'none')
          .map(([id, g]) => ({ id, level: g.level, docs: g.limited ? g.docs : undefined }))
  if (
    await act(
      {
        op: 'kb.policy',
        id: props.library.id,
        scope: scope.value,
        at: props.library.at,
        revision: props.library.policy!.revision,
        grants,
      },
      '知识库授权已更新',
    )
  )
    open.value = false
}
</script>
<template>
  <div class="row wrap">
    <button class="secondary sm" @click="edit">人员与岗位</button>
    <span class="hint"
      >{{ library.policy?.link ? '只读原库 · 与原库授权取交集' : '本地制度 · 按生效时点检索' }} ·
      {{
        library.policy?.scope === 'team'
          ? '全团队检索'
          : '已指定 ' + library.policy?.grants.length + ' 人或岗位'
      }}</span
    >
  </div>
  <Modal v-if="open" title="人员与岗位授权" :width="600" :exit="() => (open = false)">
    <div class="stack">
      <strong>{{ library.name }}</strong>
      <p v-if="library.policy?.link" class="info">
        逐人授权。本人还须有原库授权，缺少对应身份的岗位不可访问。
      </p>
      <label v-else class="field"
        ><span>授权范围</span
        ><select v-model="scope">
          <option value="selected">指定人员与岗位</option>
          <option value="team">全团队可检索，编辑者及以上可读原文</option>
        </select></label
      >
      <template v-if="scope === 'selected'">
        <input v-model="query" type="search" aria-label="搜索成员" placeholder="搜索人员和岗位" />
        <div class="people">
          <div v-for="m in people" :key="m.id" class="person stack small">
            <div class="row wrap">
              <strong class="grow">{{ m.name }}{{ m.digital ? ' · 岗位' : '' }}</strong>
              <select v-model="entries[m.id].level" class="auto" :aria-label="m.name + '访问级别'">
                <option value="none">不授权</option>
                <option value="discover">仅看库信息</option>
                <option value="search">检索片段</option>
                <option value="read">查看原文</option>
              </select>
            </div>
            <template v-if="library.documents?.length && ['search', 'read'].includes(entries[m.id].level)">
              <label class="row"><input type="checkbox" v-model="entries[m.id].limited" />限定文档</label>
              <div class="stack small" v-if="entries[m.id].limited">
                <label class="row" v-for="d in library.documents" :key="d.id"
                  ><input type="checkbox" v-model="entries[m.id].docs" :value="d.id" />{{ d.name }}</label
                >
              </div>
            </template>
          </div>
        </div>
        <p class="hint">不授权的成员无法查看历史引用。文档负责人和审批人都需要对应原文权限。</p>
      </template>
      <p v-else class="hint">将移除单独的人员和文档范围限制。已提供给其他团队的原库接入会暂停。</p>
    </div>
    <template #footer
      ><button class="secondary" @click="open = false">取消</button>
      <Btn class="primary" :why="busy || (invalid ? '请勾选至少一份限定文档，或取消限定' : '')" @click="save"
        >保存授权</Btn
      ></template
    >
  </Modal>
</template>
<style scoped>
.people {
  max-height: 48vh;
  overflow: auto;
}
.person {
  padding: 12px 0;
  border-top: 1px solid var(--line);
  font-size: 13px;
}
.person input[type='checkbox'] {
  width: 16px;
  height: 16px;
  accent-color: var(--purple);
  flex-shrink: 0;
}
</style>
