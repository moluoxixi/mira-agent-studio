<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { options, purposes, dataFields, type DataField, type EgressView } from '@mira/domain/egress'
import type { Action } from '@mira/domain/types'
import { team } from '../../../../../composables/useSession'
import { ui } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ view: EgressView; selected: string }>()
const emit = defineEmits<{ save: [x: Action]; close: [] }>()
const target = ref(props.selected)
const dest = computed(() => props.view.targets.find((t) => t.id === target.value && t.enabled))
const kind = computed(() => dest.value?.kind)
const fields = ref<DataField[]>([]),
  agents = ref<string[]>([]),
  all = ref(false),
  results = ref(''),
  params = ref('')
const allowPublic = ref(false),
  preview = ref(false),
  till = ref('')
const previous = computed(() => props.view.settings.rules.find((r) => r.target === target.value))
const split = (s: string) => s.split(/[，,\s]+/).filter(Boolean)
watch(
  target,
  () => {
    const prior = previous.value
    agents.value = prior?.agents.slice() || []
    all.value = !!prior?.all
    fields.value =
      prior?.fields.slice() ||
      (kind.value === 'model' ? ['question'] : kind.value === 'public' ? [] : ['orderId'])
    params.value = prior?.params.join('，') || ''
    results.value = prior?.results.join('，') || ''
    allowPublic.value = false
    const end = prior?.until && prior.until > Date.now() ? prior.until : Date.now() + 30 * 86400000
    till.value = new Date(end - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16)
  },
  { immediate: true },
)
const available = computed(() =>
  kind.value ? options[kind.value].filter((k) => !['question', 'orderId'].includes(k)) : [],
)
const scope = computed({
  get: () => (fields.value.includes('orderId') ? 'orderId' : 'question'),
  set: (k: 'orderId' | 'question') => {
    fields.value = [...fields.value.filter((f) => f !== 'orderId' && f !== 'question'), k]
  },
})
const blocked = computed(() => {
  if (ui.pending) return '请等待当前操作完成'
  if (!dest.value) return '请选择已启用的接收方'
  if (!all.value && !agents.value.length && !(kind.value === 'search' && fields.value.includes('direct')))
    return '请指定允许使用的助手或直接查询入口'
  if (kind.value === 'public' && !allowPublic.value) return '请先确认此连接仅查询公开资料'
  if (kind.value === 'peer' && !fields.value.includes('reply') && !split(results.value).length)
    return '请指定允许接收的回复字段'
  if (fields.value.includes('personal') && !fields.value.includes('staff'))
    return '如需办理个人委托，请同时允许事项信息'
  return Date.parse(till.value) > Date.now() ? '' : '请填写未来的到期时间'
})
function submit() {
  if (!preview.value) {
    preview.value = true
    return
  }
  emit('save', {
    op: 'save',
    target: target.value,
    all: all.value,
    agents: all.value ? [] : agents.value,
    fields: fields.value,
    results: split(results.value),
    params: split(params.value),
    confirm: true,
    confirmPublic: allowPublic.value,
    until: Date.parse(till.value),
  })
}
</script>
<template>
  <Modal :title="preview ? '核对外发范围' : '接收方授权'" :width="640" :exit="() => emit('close')">
    <div class="stack" v-if="!preview">
      <label class="field"
        >谁会收到资料<select v-model="target">
          <option value="">请选择已启用的接收方</option>
          <option v-for="t in view.targets.filter((t) => t.enabled)" :value="t.id">
            {{ t.local ? '团队内' : purposes[t.kind] }} · {{ t.name }}
          </option>
        </select></label
      >
      <template v-if="dest && kind">
        <div>
          <h3>允许哪些助手发送</h3>
          <label class="row wide"
            ><input type="checkbox" v-model="all" />此团队的所有助手，含后续新建的助手</label
          >
          <div v-if="!all" class="choices">
            <label v-for="a in team.agents.filter((a) => a.id !== target)"
              ><input v-model="agents" type="checkbox" :value="a.id" />{{ a.draft.name }}</label
            >
          </div>
        </div>
        <div v-if="kind === 'search' || kind === 'peer'">
          <h3>转交的问题</h3>
          <label class="row wide"
            ><input type="radio" name="content" v-model="scope" value="orderId" />只提供一个订单号</label
          >
          <label class="row wide"
            ><input type="radio" name="content" v-model="scope" value="question" />提供问题全文</label
          >
          <p v-if="scope === 'orderId'" class="hint">
            例如“查询订单号 PO-1278，客户是李先生”只转交“订单号 PO-1278”。找不到唯一编号时会暂停。
          </p>
        </div>
        <div v-if="kind === 'public'">
          <label class="field"
            >允许查询的编号字段（可选）<input v-model="params" placeholder="例如 code，sku" /><small
              >留空时仅可读取公开资料，不能调用查询工具。</small
            ></label
          >
          <label class="row wide"
            ><input
              type="checkbox"
              v-model="allowPublic"
            />我已确认此连接只能查公开资料，结果不含个人或企业受限信息。</label
          >
        </div>
        <div v-if="available.length">
          <h3>{{ kind === 'model' ? '允许模型处理的其他内容' : '其他授权' }}</h3>
          <p v-if="kind === 'model'" class="hint">模型会收到问题正文和角色说明，附加资料须另行选择。</p>
          <div class="choices">
            <label v-for="k in available"
              ><input type="checkbox" v-model="fields" :value="k" />{{ dataFields[k] }}</label
            >
          </div>
        </div>
        <label v-if="kind === 'peer' && !fields.includes('reply')" class="field"
          >只接收协作者返回的这些字段<input v-model="results" placeholder="例如 orderId，status" /><small
            >请对方返回结构化数据，未列出的字段会移除。</small
          ></label
        >
        <label class="field">授权到期时间<input type="datetime-local" v-model="till" /></label>
      </template>
    </div>
    <div v-else-if="dest && kind" class="stack">
      <div class="summary-table">
        <div><span>接收方</span>{{ dest.name }} · {{ purposes[kind] }}</div>
        <div>
          <span>变更前</span
          >{{
            previous?.enabled
              ? previous.fields.map((k) => dataFields[k]).join('、') ||
                previous.params.join('、') ||
                '仅读公开资料'
              : '未授权'
          }}
        </div>
        <div>
          <span>本次授权</span
          >{{ fields.map((k) => dataFields[k]).join('、') || params.trim() || '仅读公开资料' }}
        </div>
        <div>
          <span>可发起</span
          >{{
            all
              ? '所有助手'
              : team.agents
                  .filter((a) => agents.includes(a.id))
                  .map((a) => a.draft.name)
                  .join('、') || '仅直接查询'
          }}
        </div>
        <div v-if="kind === 'peer'">
          <span>可接收</span>{{ fields.includes('reply') ? '回复全文' : results }}
        </div>
        <div><span>到期</span>{{ dateTime(Date.parse(till)) }}</div>
      </div>
      <p class="info">请核对接收方和授权范围。更换目标或修改连接配置后需要重新确认。</p>
    </div>
    <template #footer
      ><button class="secondary" @click="preview ? (preview = false) : emit('close')">
        {{ preview ? '上一步' : '取消' }}
      </button>
      <Btn class="primary" :why="blocked" @click="submit">{{
        preview ? '确认授权' : '核对范围'
      }}</Btn></template
    >
  </Modal>
</template>
<style scoped>
.choices {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 18px;
  margin-top: 12px;
  padding: 14px;
  border-radius: 10px;
  background: var(--muted);
  overflow-wrap: anywhere;
}
.wide,
.hint {
  margin-top: 10px;
}
.summary-table {
  overflow-wrap: anywhere;
}
</style>
