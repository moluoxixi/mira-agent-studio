<script setup lang="ts">
import { go } from '../../../router/navigation'
import { team, state } from '../../../composables/useSession'
import { Settings2 } from '@lucide/vue'
import RunEnvironments from './components/RunEnvironments/index.vue'
</script>
<template>
  <header class="page-head web-header">
    <div>
      <h1>运行环境</h1>
      <p>组合沙箱和 Harness，设置 Agent 能使用的工具、外部连接与执行轮次。</p>
    </div>
    <button v-if="state.me.operator" class="secondary" @click="go('platform')">
      <Settings2 />节点与隔离状态
    </button>
  </header>
  <div class="manage-grid">
    <RunEnvironments :key="team.id" />
    <section class="settings-aside">
      <h3>执行边界</h3>
      <p>沙箱提供一次性工作区。Harness 在其中控制模型轮次、接收结果和提出后续动作。</p>
      <p>沙箱保持断网。Mira 在工作区外核对每次模型连接、MCP 和检索请求的权限，获准后才代为发送。</p>
      <p>验证环境会检查隔离策略、Harness 通信和回收。可另行选择团队的本机模型，检查真实推理和输出回传。</p>
      <p class="info">这些环境支持对话与受控工具。Skill 脚本可作为文件维护，尚未开放执行。</p>
    </section>
  </div>
</template>
<style scoped>
.web-header {
  margin-bottom: 24px;
}
.manage-grid {
  align-items: start;
}
</style>
