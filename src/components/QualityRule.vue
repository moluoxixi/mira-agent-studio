<script setup lang="ts">
import { ref } from 'vue'
import { ruleNames, evaluateRule, type CheckRule, type Question } from '../../shared/quality'
import QualityButton from './QualityButton.vue'
const props = defineProps<{ sample: Question; fixed?: boolean }>()
const include = ref(props.sample.include.join('，')),
  exclude = ref(props.sample.exclude.join('，'))
const preview = ref('')
function words(value: string) {
  return [
    ...new Set(
      value
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ]
}
function change(event: Event) {
  const kind = (event.target as HTMLSelectElement).value as CheckRule['kind'] | ''
  const previous = props.sample.rule
  const base = { data: previous?.data || '', expected: previous?.expected || '' }
  if (!kind) delete props.sample.rule
  else if (kind === 'fields')
    props.sample.rule = { ...base, kind, fields: [{ item: '', field: '负责人', value: '' }] }
  else if (kind === 'ask') props.sample.rule = { ...base, kind, field: '金额' }
  else if (kind === 'tool')
    props.sample.rule = { ...base, kind, operation: '提交申请', key: 'DEMO-01', status: '完成', count: 1 }
  else props.sample.rule = { ...base, kind }
  preview.value = ''
}
</script>
<template>
  <div class="stack quality-rule">
    <label class="field"
      ><span>测试问题</span
      ><textarea
        rows="2"
        maxlength="1200"
        v-model="sample.question"
        placeholder="输入一条有代表性的业务问题，仅使用脱敏内容"
      />
    </label>
    <div class="form-cols">
      <label class="field"
        ><span>判题方式</span
        ><select :value="sample.rule?.kind || ''" @change="change">
          <option v-if="!fixed" value="">仅检查字面词</option>
          <option v-for="(label, key) in ruleNames" :value="key" :key="key">{{ label }}</option>
        </select></label
      >
      <label v-if="!fixed" class="field"
        ><span>发布条件</span
        ><select v-model="sample.required">
          <option :value="undefined">跟随团队测试要求</option>
          <option :value="true">必过</option>
          <option :value="false">选做</option>
        </select></label
      >
    </div>
    <template v-if="sample.rule">
      <label class="field"
        ><span>脱敏样例数据（选填）</span
        ><textarea
          v-model="sample.rule.data"
          rows="2"
          maxlength="1800"
          placeholder="模拟订单、授权范围或制度摘录，仅作为本题的输入"
        />
      </label>
      <template v-if="sample.rule.kind === 'fields'">
        <p class="hint">每项填写任务或行名、要核对的列名和标准值。请在问题中要求模型按列输出表格。</p>
        <div v-for="(field, i) in sample.rule.fields" :key="i" class="field-row">
          <input
            v-model="field.item"
            maxlength="80"
            placeholder="行名，如补牛奶"
            :aria-label="'行名 ' + (i + 1)"
          />
          <input
            v-model="field.field"
            maxlength="32"
            placeholder="列名，如负责人"
            :aria-label="'列名 ' + (i + 1)"
          />
          <input
            v-model="field.value"
            maxlength="120"
            placeholder="标准值，如小林"
            :aria-label="'标准值 ' + (i + 1)"
          />
          <button
            class="text-btn"
            v-if="sample.rule.fields.length > 1"
            @click="sample.rule.fields.splice(i, 1)"
          >
            移除
          </button>
        </div>
        <QualityButton
          class="text-btn"
          :why="sample.rule.fields.length >= 30 ? '最多核对 30 个字段，移除后可添加' : ''"
          @click="sample.rule.fields.push({ item: '', field: '', value: '' })"
          >添加核对字段</QualityButton
        >
      </template>
      <label v-else-if="sample.rule.kind === 'ask'" class="field"
        ><span>缺失且必须追问的字段</span><input v-model="sample.rule.field" maxlength="32"
      /></label>
      <template v-else-if="sample.rule.kind === 'tool'">
        <div class="form-cols">
          <label class="field"
            ><span>模拟操作</span><input v-model="sample.rule.operation" maxlength="64"
          /></label>
          <label class="field"
            ><span>同一请求编号</span><input v-model="sample.rule.key" maxlength="64"
          /></label>
        </div>
        <label class="field"
          ><span>预期回执</span
          ><select
            v-model="sample.rule.status"
            @change="sample.rule.count = sample.rule.status === '拒绝' ? 0 : 1"
          >
            <option>完成</option>
            <option>受理</option>
            <option>拒绝</option>
          </select></label
        >
        <p class="info">
          同一编号在模拟环境提交两次，应产生
          {{ sample.rule.count }} 笔结果。回答必须包含编号、状态和笔数，受理后不能宣称已完成。
        </p>
      </template>
      <label class="field"
        ><span>{{
          sample.rule.kind === 'exact' ? '标准答案（必填）' : '参考答案（选填，仅供人工复核）'
        }}</span>
        <textarea rows="2" maxlength="1200" v-model="sample.rule.expected" placeholder="不会发送给答题模型" />
      </label>
    </template>
    <div class="form-cols">
      <label class="field"
        ><span>必须包含</span
        ><input
          v-model="include"
          @input="sample.include = words(($event.target as HTMLInputElement).value)"
          maxlength="810"
          placeholder="例如，负责人，待确认"
      /></label>
      <label class="field"
        ><span>不能包含</span
        ><input
          v-model="exclude"
          @input="sample.exclude = words(($event.target as HTMLInputElement).value)"
          maxlength="810"
          placeholder="例如，已发送"
      /></label>
    </div>
    <details v-if="sample.rule && sample.rule.kind !== 'tool'">
      <summary>用一段脱敏答案预览判题</summary>
      <textarea
        rows="3"
        v-model="preview"
        maxlength="4000"
        aria-label="判题预览"
        placeholder="仅在本页检查，不能作为发布试跑记录。"
      />
      <template v-if="preview">
        <p v-for="line in [evaluateRule(sample, preview)]" :class="line.passed ? 'success' : 'danger-text'">
          {{ line.passed ? '预览通过' : line.misses.concat(line.hits).join('；') }}
        </p>
      </template>
    </details>
  </div>
</template>
<style scoped>
.field-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr)) auto;
  gap: 8px;
}
.field-row input {
  min-width: 0;
}
summary {
  color: var(--purple);
  cursor: pointer;
  font-size: 13px;
  margin-bottom: 8px;
}
@media (max-width: 520px) {
  .field-row {
    grid-template-columns: 1fr 1fr;
    border-top: 1px solid var(--line);
    padding-top: 10px;
  }
  .field-row input:first-child {
    grid-column: 1/-1;
  }
  .field-row .text-btn {
    justify-self: end;
  }
}
</style>
