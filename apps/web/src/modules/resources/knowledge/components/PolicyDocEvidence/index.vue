<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  type PolicyCitation,
  type PolicyPassage,
  type PolicyVerification,
  factKinds,
  verdicts,
} from '@mira/domain/policy-doc'
import { requestPolicyDoc } from '../../api'
import { attempt, ui } from '../../../../../composables/useUi'
import { dateTime } from '../../../../../utils/time'
import { team, state } from '../../../../../composables/useSession'
import Modal from '../../../../../components/Modal/index.vue'
const props = defineProps<{ result: PolicyVerification }>()
const passage = ref<PolicyPassage>()
const selected = ref<PolicyCitation>()
function reason(c: PolicyCitation) {
  const lib = team.value.services.find((s) => s.id === c.library)
  return ui.pending
    ? '正在核对，请稍候'
    : lib?.knowledgeAccess !== 'read' || !lib.enabled || !lib.allowed.length
      ? '原文权限不足，请联系管理员授予此文档的查看权限'
      : ''
}
const stamp = computed(() =>
  [
    state.value.me.id,
    team.value.id,
    props.result.checkedAt,
    ...team.value.services.map(
      (s) => s.id + '/' + s.at + '/' + s.knowledgeRevision + '/' + s.knowledgeAccess,
    ),
  ].join(':'),
)
watch(stamp, () => {
  passage.value = undefined
})
async function read(c: PolicyCitation) {
  const at = stamp.value
  passage.value = undefined
  const res = await attempt(() =>
    requestPolicyDoc<PolicyPassage>({
      op: 'passage',
      team: team.value.id,
      id: c.library,
      doc: c.doc,
      v: c.version,
      part: Number(c.part),
    }),
  )
  if (res && at === stamp.value) {
    selected.value = c
    passage.value = res
  }
}
</script>
<template>
  <div class="web-card stack small">
    <div class="row wrap">
      <strong :class="{ success: result.status === 'verified', 'danger-text': result.status === 'error' }">{{
        result.label
      }}</strong>
      <span class="hint">核对时间 {{ dateTime(result.checkedAt) }} · 按当时依据判定</span>
    </div>
    <div v-for="(f, i) of result.findings" :key="i" class="finding">
      <p>
        <b>{{ verdicts[f.status] }} · {{ factKinds[f.kind] }}</b
        >　{{ f.message }}
      </p>
      <div class="row wrap" v-for="c of f.citations" :key="c.library + c.doc + c.part">
        <span class="grow hint"
          >{{ c.name }} v{{ c.version }} · {{ c.scope }} · 第 {{ c.part }} 段第 {{ c.sentence }} 句<br />{{
            dateTime(c.from)
          }}
          至 {{ dateTime(c.until) }}</span
        >
        <Btn class="text-btn" :why="reason(c)" @click="read(c)">定位原文</Btn>
      </div>
    </div>
    <p class="hint">{{ result.next }}</p>
  </div>
  <Modal v-if="passage && selected" title="当时依据" :width="620" :exit="() => (passage = undefined)">
    <div class="stack">
      <strong>{{ passage.meta.name }} v{{ passage.meta.v }} · {{ passage.meta.status || '历史资料' }}</strong>
      <p class="hint">{{ selected.scope }} · 文档编号 {{ selected.doc }} · 第 {{ passage.part }} 段</p>
      <div class="preview-text">
        <p v-for="(line, i) of passage.lines" :key="i">
          <mark v-if="i + 1 === selected.sentence">{{ line }}</mark><template v-else>{{ line }}</template>
        </p>
      </div>
      <p class="hint">重新办理前需按当前权限和生效版本再次核验。</p>
    </div>
  </Modal>
</template>
<style scoped>
.finding {
  border-top: 1px solid var(--line);
  padding-top: 10px;
  display: grid;
  gap: 8px;
  overflow-wrap: anywhere;
}
mark {
  background: #fff0ac;
}
</style>
