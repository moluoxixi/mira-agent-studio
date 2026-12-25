<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { Cable, CheckCircle2 } from '@lucide/vue'
import { toast } from '../../../../../composables/useUi'
import { libraryPaths } from '../../api'
import { useEnterprise } from '../../../../../utils/request/session'
import { state } from '../../../../../composables/useSession'
import Modal from '../../../../../components/Modal/index.vue'
import { products, type Catalog, type Probe, type Status } from '../../enterprise'
const props = defineProps<{ status: Status }>()
const emit = defineEmits<{ close: []; refresh: [] }>()
const call = useEnterprise()
const fresh = computed(() => props.status.state === 'unbound')
const catalog = ref<Catalog>(),
  selected = ref(''),
  agreement = ref(false),
  confirmStop = ref(false)
const proof = ref<Probe>(),
  id = ref(''),
  busy = ref(false),
  error = ref('')
const chosen = computed(() => catalog.value?.sources.find((s) => s.sourceId === selected.value))
const wait = computed(() => (busy.value ? '正在核对连接，请等待当前操作完成' : ''))
const why = computed(() => wait.value || (!chosen.value ? '请先选择已授权的知识库连接' : ''))
function reset() {
  proof.value = undefined
  agreement.value = false
  error.value = ''
  confirmStop.value = false
}
watch(selected, reset, { flush: 'sync' })
async function action(work: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await work()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '连接中断，请刷新后核对当前状态。'
  } finally {
    busy.value = false
  }
}
onMounted(() =>
  action(async () => {
    catalog.value = await call<Catalog>(libraryPaths.catalog)
    const list = catalog.value.sources
    if (list.length === 1) selected.value = list[0].sourceId
    else if (props.status.state !== 'unbound') selected.value = props.status.sourceId
  }),
)
function probe() {
  if (why.value) return
  reset()
  void action(async () => {
    const sourceId = selected.value
    const check = await call<Probe>(libraryPaths.probe, { sourceId })
    if (
      selected.value !== sourceId ||
      check.sourceId !== sourceId ||
      check.provider !== chosen.value?.provider
    )
      return
    proof.value = check
    id.value = crypto.randomUUID()
  })
}
function connect() {
  if (why.value || !proof.value || !agreement.value) return
  const { sourceId, confirmation } = proof.value
  void action(async () => {
    if (fresh.value) await call(libraryPaths.bind, { sourceId, confirmation, requestId: id.value })
    else await call(libraryPaths.repair, { sourceId, confirmation, revision: props.status.revision })
    toast(
      state.value.authorization
        ? '知识库连接已更新'
        : fresh.value
          ? '知识库已接入，请设置外发授权'
          : '原连接已启用，请重新确认外发授权',
    )
    emit('refresh')
  })
}
function stop() {
  if (!confirmStop.value) return
  void action(async () => {
    await call(libraryPaths.disable, { revision: props.status.revision })
    toast('知识库已停用')
    emit('refresh')
  })
}
</script>
<template>
  <component
    :is="fresh ? 'section' : Modal"
    v-bind="
      fresh ? { class: 'web-card' } : { title: '管理知识库连接', width: 560, exit: () => emit('close') }
    "
  >
    <div class="stack">
      <template v-if="fresh">
        <h2>接入企业知识库</h2>
        <p>
          为这家企业选择一个已授权的知识库。首次接入后固定来源，停用也不会解除绑定。<template
            v-if="!state.authorization"
            >接入后请在「外发授权」中核准直接检索和指定助手的发送范围。</template
          >
        </p>
        <div class="row wrap" v-if="catalog">
          <span v-for="code in catalog.providers" :key="code" class="vendor">{{ products[code] }}</span>
        </div>
      </template>
      <template v-else-if="status.state !== 'unbound'">
        <h3>{{ status.title || status.sourceId }} · {{ products[status.provider] }}</h3>
        <p class="hint">
          只允许修复同一知识库的连接。重新启用后，原外发授权失效。请在「外发授权」中重新确认接收方和允许发送的内容，再检索新引用。
        </p>
      </template>
      <p v-if="error" class="info warn" role="alert">{{ error }}</p>
      <template v-if="confirmStop">
        <p class="info warn">
          停用后，本企业所有团队都将暂停检索，依赖知识库的 Agent 也将受影响。上游文档和当前绑定会保留。
        </p>
        <div class="row end wrap">
          <Btn class="secondary" :why="wait" @click="confirmStop = false">取消</Btn>
          <Btn class="primary" :why="wait" @click="stop">确认停用</Btn>
        </div>
      </template>
      <template v-else>
        <p class="info" v-if="catalog && !catalog.sources.length">
          没有符合条件的连接。请联系部署管理员核对数据集、读取范围和凭据有效期，再刷新页面。
        </p>
        <template v-else-if="catalog">
          <label v-if="catalog.sources.length > 1" class="field"
            ><span>已授权的连接</span>
            <select v-model="selected" aria-label="知识库连接">
              <option value="">选择知识库</option>
              <option v-for="source in catalog.sources" :key="source.sourceId" :value="source.sourceId">
                {{ products[source.provider] }} · {{ source.title || source.sourceId }}
              </option>
            </select>
          </label>
          <div v-else-if="chosen" class="connection row wrap">
            <Cable class="purple" :size="19" /><strong>{{
              fresh ? chosen.title || chosen.sourceId : '原连接'
            }}</strong>
            <span class="hint">{{ products[chosen.provider] }} · {{ chosen.sourceId }}</span>
          </div>
          <p class="hint">验证时只发送固定探测词。接入后，检索问题将交给所选产品，文档在原系统维护。</p>
          <template v-if="proof">
            <div class="row"><CheckCircle2 color="#188c64" :size="18" />连接验证通过</div>
            <label class="web-check">
              <input type="checkbox" v-model="agreement" />
              <span>{{
                fresh
                  ? '我已核对企业归属和整库授权，确认固定使用此知识库。'
                  : '我已核对原知识库及其授权范围，确认更新此连接。'
              }}</span>
            </label>
          </template>
          <div class="row wrap">
            <Btn :class="proof ? 'secondary' : 'primary'" :why="why" @click="probe">{{
              proof ? '重新验证' : '验证连接'
            }}</Btn>
            <Btn
              v-if="proof"
              class="primary"
              :why="why || (!agreement ? '请核对并确认知识库的授权范围' : '')"
              @click="connect"
              >{{ fresh ? '确认接入' : '确认并启用' }}</Btn
            >
          </div>
        </template>
        <Btn
          v-if="status.state === 'ready' || status.state === 'blocked'"
          class="text-btn stop"
          :why="wait"
          @click="confirmStop = true"
          >停用知识库</Btn
        >
      </template>
    </div>
  </component>
</template>
<style scoped>
.connection {
  background: #f7f7fb;
  padding: 15px;
  border-radius: 10px;
  overflow-wrap: anywhere;
}
.vendor {
  border: 1px solid var(--line);
  font-size: 13px;
  border-radius: 8px;
  padding: 7px 12px;
}
.stop {
  color: #b83b49;
  justify-self: start;
}
</style>
