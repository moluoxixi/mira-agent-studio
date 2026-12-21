<script setup lang="ts">
import { Plus, Trash2 } from '@lucide/vue'
import type { ApiField } from '@mira/contracts/authoring'
import { fieldTypes, newField } from '@mira/domain/tool-spec'
const { fields, output } = defineProps<{ fields: ApiField[]; output?: boolean }>()
const names = { string: '文本', number: '数字', integer: '整数', boolean: '布尔' }
</script>
<template>
  <section class="stack small">
    <div class="row wrap">
      <h3>{{ output ? '返回给 Agent 的字段' : '请求参数' }} · {{ fields.length }}</h3>
      <Btn
        class="text-btn push"
        :why="fields.length >= 24 && '最多 24 个，请先删除多余字段'"
        @click="fields.push(newField())"
      >
        <Plus />添加{{ output ? '返回字段' : '参数' }}
      </Btn>
    </div>
    <p class="hint">
      {{
        output
          ? '只会传递下方选定的字段。嵌套对象用点号取值，例如 data.count。'
          : '工具参数会映射到对应的业务字段。不要填密钥或身份信息。'
      }}
    </p>
    <fieldset class="mapping" v-for="(field, i) in fields" :key="i">
      <legend>{{ output ? '返回字段' : '入参' }} {{ i + 1 }}</legend>
      <label class="field"
        ><span>工具字段</span><input maxlength="64" v-model="field.name" placeholder="例如 sku"
      /></label>
      <label class="field"
        ><span>{{ output ? '返回路径' : '业务字段' }}</span>
        <input
          :maxlength="output ? 160 : 64"
          v-model="field.field"
          :placeholder="output ? 'data.sku' : 'itemCode'"
        />
      </label>
      <label class="field"
        ><span>格式</span
        ><select v-model="field.type">
          <option v-for="option in fieldTypes" :value="option" :key="option">{{ names[option] }}</option>
        </select></label
      >
      <label class="web-check"
        ><input type="checkbox" v-model="field.required" />{{ output ? '必须返回' : '必填' }}</label
      >
      <label class="field desc"
        ><span class="visually-hidden">字段说明</span
        ><input maxlength="150" v-model="field.description" placeholder="字段说明、含义或单位"
      /></label>
      <button
        class="ico remove"
        :aria-label="'移除' + (output ? '返回字段' : '入参') + (i + 1)"
        @click="fields.splice(i, 1)"
      >
        <Trash2 />
      </button>
    </fieldset>
  </section>
</template>
<style scoped>
.mapping {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 100px 94px 32px;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 12px;
  margin: 0;
  align-items: end;
}
legend {
  color: var(--soft);
  font-size: 12px;
  padding: 0 6px;
}
.mapping .field {
  min-width: 0;
}
.mapping .web-check {
  align-self: end;
  min-height: 40px;
}
.remove {
  grid-row: 1;
  grid-column: 5;
  align-self: end;
  margin-bottom: 4px;
}
.desc {
  grid-column: 1/-1;
}
.visually-hidden {
  position: absolute;
  clip-path: inset(50%);
  width: 1px;
  height: 1px;
  overflow: hidden;
}
@media (max-width: 730px) {
  .mapping {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) 32px;
  }
  .remove {
    grid-column: 3;
  }
  .mapping .field:nth-of-type(3) {
    grid-column: 1;
  }
}
</style>
