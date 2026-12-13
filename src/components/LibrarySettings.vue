<script setup lang="ts">
import { computed, ref } from 'vue'
import { UsersRound, ArrowLeftRight } from '@lucide/vue'
import { act, api, attempt, refresh, team, state, ui, toast } from '../studio'
import Modal from './Modal.vue'
import type { Service } from '../../shared/types'
import type { LibraryGrant, LibraryLevel } from '../../shared/knowledge'
const props = defineProps<{ library: Service }>()
const emit = defineEmits<{ changed: [] }>()
const dialog = ref<'' | 'policy' | 'index'>('')
const scope = ref<'selected' | 'team'>('selected')
const entries = ref<Record<string, { level: LibraryLevel; limited: boolean; docs: string[] }>>({})
const keyword = ref('')
const rows = computed(() => team.value.members.filter((m) => m.name.includes(keyword.value.trim())))
const chosen = computed(() => Object.values(entries.value).filter((e) => e.level !== 'none').length)
const busy = computed(() => (ui.pending ? '正在保存，请稍候' : ''))
const invalid = computed(() =>
  Object.values(entries.value).some((e) => e.level !== 'none' && e.limited && !e.docs.length),
)
const sources = computed(() => state.value.sources.filter((s) => s.type === 'ragflow'))
const backend = ref('local'),
  source = ref(''),
  agreed = ref(false)
const currentRemote = computed(() => props.library.index?.active ?? props.library.type === 'ragflow')
const snapshot = ref({ id: '', at: 0, revision: 0, indexAt: 0 })
const missing = computed(() => {
  if (busy.value) return busy.value
  if (backend.value === 'ragflow' && !source.value) return '请先在模型与连接中登记 RAGFlow 数据集，再选择连接'
  if (!agreed.value) return '请先确认文档核对和切换范围'
  return ''
})
function open(target: 'policy' | 'index') {
  const s = props.library
  snapshot.value = { id: s.id, at: s.at, revision: s.policy?.revision || 0, indexAt: s.index?.at || 0 }
  keyword.value = ''
  scope.value = s.policy?.scope || 'selected'
  entries.value = Object.fromEntries(
    team.value.members.map((m) => {
      const grant = s.policy?.grants.find((g) => g.id === m.id)
      return [
        m.id,
        {
          level: grant?.level || (!s.policy && m.id === state.value.me.id ? 'read' : 'none'),
          limited: !!grant?.docs,
          docs: grant?.docs?.slice() || [],
        },
      ]
    }),
  )
  backend.value = currentRemote.value ? 'local' : 'ragflow'
  source.value = s.type === 'ragflow' ? s.source : s.index?.source || sources.value[0]?.id || ''
  agreed.value = false
  dialog.value = target
}
function close() {
  if (!ui.pending) dialog.value = ''
}
async function apply() {
  const grants: LibraryGrant[] = []
  if (scope.value === 'selected')
    for (const [id, e] of Object.entries(entries.value)) {
      if (e.level !== 'none') grants.push({ id, level: e.level, docs: e.limited ? e.docs : undefined })
    }
  if (await act({ op: 'kb.policy', ...snapshot.value, scope: scope.value, grants }, '知识库授权已更新')) {
    dialog.value = ''
    emit('changed')
  }
}
async function switchIndex() {
  const teamId = team.value.id
  const r = await attempt(() =>
    api<{ count: number }>('knowledge', {
      op: 'switch',
      ...snapshot.value,
      team: teamId,
      backend: backend.value,
      source: source.value,
      confirmed: agreed.value,
      importEmpty: !props.library.documents?.length && agreed.value,
    }),
  )
  if (r && team.value.id === teamId) {
    await refresh()
    toast('已核对 ' + r.count + ' 份文档，检索方式已更新')
    dialog.value = ''
    emit('changed')
  }
}
</script>
<template>
  <div class="row wrap">
    <button class="secondary sm" @click="open('policy')"><UsersRound />人员与岗位</button>
    <button class="secondary sm" @click="open('index')"><ArrowLeftRight />切换检索</button>
    <span class="hint"
      >{{
        library.policy?.scope === 'selected'
          ? '已指定 ' + library.policy.grants.length + ' 人或岗位'
          : library.policy
            ? '团队可检索'
            : '沿用原有授权'
      }}
      · {{ currentRemote ? 'RAGFlow' : '本地检索' }}</span
    >
  </div>
  <Modal
    v-if="dialog"
    :width="640"
    :exit="close"
    :title="dialog === 'policy' ? '人员与岗位授权' : '切换检索方式'"
  >
    <div class="stack access">
      <strong>{{ library.name }}</strong>
      <template v-if="dialog === 'policy'">
        <div class="tabs slim">
          <button :class="{ active: scope === 'selected' }" @click="scope = 'selected'">
            指定人员与岗位
          </button>
          <button :class="{ active: scope === 'team' }" @click="scope = 'team'">全团队</button>
        </div>
        <template v-if="scope === 'selected'">
          <p class="hint">
            检索可以看到匹配片段。查看原文还可打开文档和历史版本。个人委托只查委托人与岗位共同获准的资料。
          </p>
          <input
            v-model="keyword"
            type="search"
            placeholder="搜索姓名或数字员工"
            aria-label="搜索人员和岗位"
          />
          <ul class="people">
            <li v-for="m in rows" :key="m.id">
              <template v-if="entries[m.id]">
                <div class="row wrap">
                  <div class="grow">
                    <strong>{{ m.name }}</strong>
                    <p class="hint">
                      {{ m.digital ? '数字员工 · 岗位' : m.role === 'owner' ? '团队管理员' : '团队成员' }}
                    </p>
                  </div>
                  <select class="auto" v-model="entries[m.id].level" :aria-label="m.name + '的知识库权限'">
                    <option value="none">不授权</option>
                    <option value="discover">仅看目录</option>
                    <option value="search">检索片段</option>
                    <option value="read">查看原文</option>
                  </select>
                </div>
                <div
                  v-if="library.documents?.length && ['search', 'read'].includes(entries[m.id].level)"
                  class="subset"
                >
                  <label class="row"><input type="checkbox" v-model="entries[m.id].limited" />限定文档</label>
                  <div v-if="entries[m.id].limited" class="list">
                    <label class="row" v-for="d in library.documents" :key="d.id"
                      ><input type="checkbox" v-model="entries[m.id].docs" :value="d.id" />{{ d.name }}</label
                    >
                  </div>
                </div>
              </template>
            </li>
          </ul>
          <p v-if="!rows.length" class="hint">没有匹配的人员或岗位。</p>
          <p class="hint">
            将授权
            {{ chosen }}
            位成员或岗位。其余成员将无法再通过历史引用获取资料。管理员需要全库原文权限才能维护文档。
          </p>
        </template>
        <p class="role-note" v-else>
          允许所有团队成员和数字员工检索全部文档，编辑者、发布人及管理员可查看原文。保存后将清除个别授权限制。
        </p>
      </template>
      <template v-else>
        <p class="hint">
          已有 Agent 继续使用同一个知识库。切换前核对文档，核对失败时继续使用原来的检索方式。
        </p>
        <label class="field"
          ><span>切换到</span
          ><select v-model="backend">
            <option value="local">本地检索</option>
            <option value="ragflow">RAGFlow</option>
          </select></label
        >
        <label v-if="backend === 'ragflow' && library.type === 'knowledge'" class="field"
          ><span>已登记的数据集连接</span>
          <select v-model="source">
            <option value="">选择 RAGFlow 连接</option>
            <option v-for="s in sources" :key="s.id" :value="s.id">{{ s.name }}</option>
          </select>
        </label>
        <p v-if="backend === 'ragflow' && !source" class="info warn">
          请联系部署管理员在「模型与连接」中登记 RAGFlow 数据集。
        </p>
        <p class="role-note">
          仅从已登记连接读取文档与片段。{{
            library.documents?.length
              ? '已有资料需与远程内容一致，不会覆盖或上传本地文档。'
              : '本地无文档时，会将远程数据集的全部可用片段导入本库。'
          }}
          使用 RAGFlow 后，检索问题会发送到该连接。
        </p>
        <label class="row"
          ><input type="checkbox" v-model="agreed" />已确认数据来源、文档范围和接收查询的服务</label
        >
      </template>
    </div>
    <template #footer>
      <Btn class="secondary" :why="busy" @click="close">取消</Btn>
      <Btn
        v-if="dialog === 'policy'"
        class="primary"
        :why="busy || (scope === 'selected' && invalid ? '请勾选限定范围内的文档，或取消限定' : '')"
        @click="apply"
        >保存授权</Btn
      >
      <Btn v-else class="primary" :why="missing" @click="switchIndex">核对并切换</Btn>
    </template>
  </Modal>
</template>
<style scoped>
.people {
  list-style: none;
  max-height: 42vh;
  overflow: auto;
}
.people li {
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}
.subset {
  font-size: 13px;
  display: grid;
  gap: 6px;
  margin-top: 6px;
}
.list {
  padding: 8px 12px;
  background: var(--muted);
  border-radius: 8px;
  display: grid;
  gap: 6px;
  overflow-wrap: anywhere;
}
.access input[type='checkbox'] {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  accent-color: var(--purple);
}
</style>
