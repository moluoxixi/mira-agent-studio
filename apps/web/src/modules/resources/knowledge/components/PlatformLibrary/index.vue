<script setup lang="ts">
import { computed, ref } from 'vue'
import { BookOpenText, Link2 } from '@lucide/vue'
import { act } from '../../../../../composables/useWorkspace'
import { go } from '../../../../../router/navigation'
import { state, team } from '../../../../../composables/useSession'
import { ui } from '../../../../../composables/useUi'
import Empty from '../../../../../components/Empty/index.vue'
import Modal from '../../../../../components/Modal/index.vue'
const emit = defineEmits<{ linked: [id: string]; legacy: [] }>()
const platform = computed(() => state.value.libraryPlatform)
const options = computed(() => state.value.sources.filter((s) => s.type === 'ragflow' && !s.allowIndexing))
const source = ref(''),
  agreement = ref(false),
  dialog = ref(false),
  selected = ref('')
const selectedHome = computed(() => platform.value?.choices?.filter((r) => r.team === team.value.id) || [])
async function attach() {
  const id = await act(
    {
      op: 'kb.attach',
      source: source.value,
      sourceAt: options.value.find((s) => s.id === source.value)?.at,
      confirmed: agreement.value,
    },
    '已接入，请在权限与设置中明确授权',
  )
  if (id) {
    dialog.value = false
    emit('linked', id)
  }
}
async function resolve() {
  const roots = platform.value?.choices?.map(({ id, team }) => ({ id, team }))
  if (
    await act(
      { op: 'kb.resolveConflict', id: selected.value, confirmed: agreement.value, roots },
      '已确认唯一来源，旧库已封存',
    )
  )
    emit('linked', selected.value)
}
function openSource() {
  source.value = options.value[0]?.id || ''
  dialog.value = true
}
</script>
<template>
  <section v-if="platform?.state === 'conflict'" class="web-card stack">
    <h2>需要确认唯一的知识来源</h2>
    <p>升级前存在多个知识库。已暂停检索，旧文件和发布版本仍然保留。</p>
    <template v-if="platform.canManage">
      <p class="info warn">
        选择当前团队中应当保留的平台库。其余库将封存，旧 Agent
        不会自动改查新库。要选择其他团队的库，请先切换到对应团队。
      </p>
      <label class="row" v-for="item in selectedHome" :key="item.id"
        ><input type="radio" v-model="selected" :value="item.id" />{{ item.name }}</label
      >
      <label class="row"
        ><input type="checkbox" v-model="agreement" />我确认保留所选来源并封存其余
        {{ (platform.choices?.length || 1) - 1 }} 个旧库。</label
      >
      <div>
        <Btn
          class="primary"
          :why="
            ui.pending ? '请等待处理完成' : !agreement || !selected ? '请先选择唯一来源并确认封存范围' : ''
          "
          @click="resolve"
          >确认全平台来源</Btn
        >
      </div>
    </template>
    <p v-else class="hint">请联系平台管理员处理。</p>
  </section>
  <Empty
    v-else-if="platform?.state === 'active'"
    title="当前账号尚未获得知识库授权"
    detail="全平台共用一个知识库。请联系平台管理员为当前团队的人员或岗位授权。"
  >
    <button v-if="state.role === 'owner'" class="secondary" @click="emit('legacy')">
      <BookOpenText />核对原库授权
    </button>
  </Empty>
  <Empty
    v-else
    title="尚未接入平台知识库"
    :detail="
      platform?.canManage
        ? '可只读接入已登记的 RAGFlow 数据集。其他知识库产品请由管理员配置企业服务。'
        : '需要平台管理员先接入知识库并分配权限。'
    "
  >
    <div class="row wrap" v-if="platform?.canManage">
      <button class="secondary" @click="openSource()"><Link2 />接入已有库</button>
    </div>
  </Empty>
  <Modal v-if="dialog" title="接入已有知识库" :exit="() => (dialog = false)" :width="540">
    <div class="stack">
      <label v-if="options.length" class="field"
        ><span>已登记的知识来源</span
        ><select v-model="source">
          <option v-for="s of options" :value="s.id" :key="s.id">{{ s.name }}</option>
        </select></label
      >
      <p v-else class="info">请先在连接管理中登记 RAGFlow 数据集，再返回这里确认。</p>
      <div><button class="text-btn" @click="go('connections')">管理连接</button></div>
      <p>正文和版本由来源系统维护。接入后仍需在业务权限中允许向该服务发送检索问题。</p>
      <p class="info warn">
        此接法只支持整库检索。Mira 控制谁能发起查询，无法替外部来源识别文件原有权限。请先确认内容没有混放。
      </p>
      <label class="row"
        ><input
          type="checkbox"
          v-model="agreement"
        />仅登记来源。接入后，任何人（包括我自己）都不能检索，需另行授权。</label
      >
    </div>
    <template #footer>
      <button class="secondary" @click="dialog = false">取消</button>
      <Btn
        class="primary"
        :why="
          ui.pending
            ? '请等待处理完成'
            : !source
              ? '请先登记并选择连接'
              : !agreement
                ? '请先核对整库范围并确认'
                : ''
        "
        @click="attach"
        >确认接入</Btn
      >
    </template>
  </Modal>
</template>
