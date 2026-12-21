<script setup lang="ts">
import { Cpu } from '@lucide/vue'
import type { Model } from '@mira/contracts/models'
const { provider: p } = defineProps<{
  provider: Model
  current: boolean
  editable: boolean
  enabled: boolean
  preferred: boolean
}>()
defineEmits<{ enable: [selected: boolean]; prefer: [] }>()
</script>
<template>
  <section class="box">
    <div class="row wrap">
      <span class="tile"><Cpu /></span>
      <div class="grow">
        <h3>{{ p.name }}</h3>
        <span class="state-dot" :class="{ live: p.ready }">{{ p.ready ? '已配置' : '未就绪' }}</span>
      </div>
      <span v-if="current" class="chip purple">默认模型</span>
    </div>
    <div class="model-info">
      <span>运行环境</span>{{ p.provider === 'local' ? '本机推理' : '远程服务' }}<span>模型接口</span
      >{{
        p.provider === 'local' ? 'llama.cpp' : p.provider === 'chat' ? 'Chat Completions' : 'Open Responses'
      }}
    </div>
    <p v-if="!p.ready" class="info warn">
      {{
        p.provider === 'local'
          ? '还没找到模型文件。请在项目目录执行 npm run model，下载完成后刷新。'
          : '此连接已停用，请联系部署管理员恢复。'
      }}
    </p>
    <div class="hint">
      上下文 {{ p.context.toLocaleString() }} Tokens{{
        p.provider === 'local'
          ? ''
          : ' · 每百万 Token 输入 ¥' + (p.inputPrice || 0) + ' / 输出 ¥' + (p.outputPrice || 0)
      }}
    </div>
    <p v-if="p.id === 'local-4b'" class="hint">
      练习表用此模型验证过。首次使用或切换本机模型时，需要等待权重加载。启用后可在助手编辑页选择。
    </p>
    <div v-if="editable" class="row wrap">
      <label class="row"
        ><input
          type="checkbox"
          :aria-label="p.name + ' 团队启用'"
          :checked="enabled"
          @change="$emit('enable', ($event.target as HTMLInputElement).checked)"
        />团队启用</label
      >
      <label class="row"
        ><input
          type="radio"
          :aria-label="p.name + ' 设为默认'"
          name="default"
          :checked="preferred"
          @change="$emit('prefer')"
        />设为默认</label
      >
    </div>
  </section>
</template>
<style scoped>
.model-info {
  background: #f8f9fb;
  border-radius: 9px;
  padding: 13px 16px;
  font-size: 13px;
  display: grid;
  grid-template-columns: 80px 1fr;
  gap: 9px;
}
.model-info span {
  color: var(--soft);
}

.model-info {
  grid-template-columns: 80px minmax(0, 1fr);
}
</style>
