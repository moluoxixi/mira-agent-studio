<script setup lang="ts">
import { ref } from 'vue'
import type { Service, Source } from '@mira/contracts/mcp'
import type { ToolDraft, ToolSpec } from '@mira/contracts/authoring'
import { ui } from '../../../../../composables/useUi'
import { state } from '../../../../../composables/useSession'
import Modal from '../../../../../components/Modal/index.vue'
import { ConnectionLink } from '../../../../settings/connections/ui'
import { useToolBuilder } from '../../composables/useToolBuilder'
import FieldRows from '../FieldRows/index.vue'
import SpecImport from '../SpecImport/index.vue'
const props = defineProps<{ service?: Service; draft?: ToolDraft; connection?: Source }>()
const emit = defineEmits<{ done: [ready: boolean, id?: string]; close: [] }>()
const {
  original,
  spec,
  source,
  busy,
  confirmed,
  stale,
  connections,
  endpoint,
  used,
  pending,
  issue,
  fill,
  submit,
  discard,
} = useToolBuilder(props.service, props.draft, (ready, id) => emit('done', ready, id), props.connection)
const docs = ref<HTMLDetailsElement>()
const title = ref<HTMLInputElement>()
function pick(d: ToolSpec) {
  if (!fill(d)) return
  if (docs.value) docs.value.open = false
  title.value?.focus()
}
function exit() {
  if (!ui.dirty || window.confirm('放弃未保存的工具修改？')) emit('close')
}
</script>
<template>
  <Modal
    :title="draft ? '编辑工具草稿' : original ? '更新工具定义' : '创建工具'"
    :width="780"
    :exit="exit"
    side
  >
    <div class="stack definition">
      <p class="hint">一个工具对应一个已登记的业务接口。可以手动填写，或从接口文档中提取后逐项核对。</p>
      <div v-if="original" class="stack small">
        <strong>{{ original.name }} · v{{ original.api?.version }}</strong>
        <p v-if="!stale" class="info warn">
          更新后停用旧授权。{{
            used.length
              ? '以下 Agent 需要重新核对工具并发布 · ' + used.map((a) => a.name).join('、')
              : '暂无引用此工具的 Agent。'
          }}
        </p>
        <details v-if="original.apiHistory?.length">
          <summary>历史版本 · {{ original.apiHistory.length }}</summary>
          <div v-for="item in [...original.apiHistory].reverse()" :key="item.version" class="row wrap">
            <strong>v{{ item.version }}</strong
            ><code>{{ item.spec.method }} {{ item.spec.path }}</code>
            <button class="text-btn push" @click="pick(item.spec)">载入此版本</button>
          </div>
          <p class="hint">载入只替换表单内容，生成新版本后仍需重新授权。</p>
        </details>
      </div>
      <p v-if="connection?.operation && connection.id === source" class="info">
        已选择 {{ connection.name }} ·
        <code>{{ connection.operation.method }} {{ connection.operation.path }}</code>
      </p>
      <details class="paper" ref="docs" :open="!draft && !original">
        <summary>接口文档与 AI 提取</summary>
        <SpecImport :endpoint="endpoint" @pick="pick" @running="busy = $event" />
      </details>
      <div v-if="spec.questions.length" class="info warn stack small">
        <strong>{{ spec.questions.length }} 项待核对</strong>
        <div class="row wrap" v-for="(q, i) in spec.questions" :key="i">
          <span class="grow">{{ q }}</span><button class="text-btn" @click="spec.questions.splice(i, 1)">
            已核对
          </button>
        </div>
      </div>
      <label class="field"
        ><span>工具标识</span
        ><input ref="title" v-model="spec.name" maxlength="64" placeholder="例如 inventory_lookup"
      /></label>
      <label class="field"
        ><span>用途和调用条件</span
        ><textarea
          rows="2"
          v-model="spec.description"
          maxlength="300"
          placeholder="例如根据货号查询可用库存，返回件数。"
        />
      </label>
      <div class="row wrap">
        <label class="field method"
          ><span>方法</span
          ><select v-model="spec.method">
            <option>GET</option>
            <option>POST</option>
          </select></label
        >
        <label class="field grow"
          ><span>接口路径</span><input maxlength="300" v-model="spec.path" placeholder="/inventory"
        /></label>
      </div>
      <label class="field">
        <span>业务 HTTP 接口</span>
        <select v-model="source">
          <option value="">选择已登记的连接</option>
          <option v-for="entry in connections" :value="entry.id" :key="entry.id">
            {{ entry.name }} · {{ entry.operation?.method }} {{ entry.operation?.path }}
          </option>
        </select>
      </label>
      <p class="hint">
        连接由平台管理员登记。只支持固定路径、GET 查询参数或 POST JSON。可先保存草稿。<ConnectionLink
          v-if="state.me.operator"
          compact
        />
      </p>
      <p class="info warn" v-if="spec.method === 'POST'">
        写入将带上操作编号 operationId。需要个人或岗位授权、独立审批，并校验 operationId、status 和 receipt
        回执。
      </p>
      <FieldRows :fields="spec.inputs" />
      <FieldRows :fields="spec.outputs" output />
      <label class="field"
        ><span>接口异常与处理</span
        ><textarea
          v-model="spec.errors"
          rows="2"
          maxlength="400"
          placeholder="例如 404 表示未找到货号，提示核实。"
        />
      </label>
      <label class="field"
        ><span>文档依据</span
        ><textarea
          v-model="spec.evidence"
          rows="3"
          maxlength="600"
          placeholder="保留版本、章节或最短必要原文。"
        />
      </label>
      <p v-if="issue" class="info warn" role="status">{{ issue }}</p>
      <label v-else class="web-check"
        ><input
          type="checkbox"
          v-model="confirmed"
        />我已核对接口、每个字段及影响范围，确认生成后需单独授权。</label
      >
    </div>
    <template #footer>
      <Btn v-if="draft" class="text-btn delete" :why="pending" @click="discard">删除草稿</Btn>
      <button v-else class="text-btn" @click="exit">取消</button>
      <Btn class="secondary" :why="pending" @click="submit(false)">{{
        stale ? '另存新草稿' : '保存草稿'
      }}</Btn>
      <Btn
        class="primary"
        :why="pending || issue || (!confirmed && '请先勾选确认已核对接口和字段')"
        @click="submit(true)"
        >{{ original ? '生成新版本' : '生成工具' }}</Btn
      >
    </template>
  </Modal>
</template>
<style scoped>
.definition {
  gap: 17px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  font-weight: 600;
  font-size: 14px;
}
details[open] summary {
  margin-bottom: 14px;
}
.paper {
  border: 1px solid var(--line);
  border-radius: 12px;
  padding: 16px;
}
.method {
  width: 110px;
}
.delete {
  margin-right: auto;
  color: #a63838;
}
.row .field {
  min-width: 0;
}
@media (max-width: 460px) {
  .method {
    width: 88px;
  }
}
</style>
