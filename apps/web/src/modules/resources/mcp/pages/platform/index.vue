<script setup lang="ts">
import { actionPolicy, warehouseAction } from '@mira/contracts/tool-policy'
import { ref, computed, onMounted } from 'vue'
import { Database, RefreshCw, ShieldCheck, ExternalLink } from '@lucide/vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { can } from '../../../../../utils/request/platform.ts'
import { go } from '../../../../../router/navigation.ts'
import { fieldLabels, toolLabels } from '../../../../management/business/public.ts'
import { gatewayPermissions } from '../../../../management/gateway/public.ts'
import { CreationPanel, DependencyPanel } from '../../../../workbench/agent/ui'
import { CapabilitySearch } from '../../../catalog/ui'
import OnboardingPanel from '../../components/OnboardingPanel/index.vue'
import { visibleTools } from '../../client.ts'
const { busy, error, run } = useOperation()
const catalog = ref<Awaited<ReturnType<typeof visibleTools>>>()
const tools = computed(() => catalog.value?.tools ?? [])
const empty: Record<string, string> = {
  unconfigured: '尚未连接授权网关。请联系企业管理员登记工作台。',
  target_unverified: '仓储登记还未核对通过，请由管理员检查连接。',
  package_review_required: '适配包已更新，等待接入管理员复核发布。',
  ready: '当前工作空间暂无可用工具，请向接入管理员申请开放。',
}
function reload() {
  return run(async () => {
    catalog.value = undefined
    catalog.value = await visibleTools()
  })
}
onMounted(reload)
</script>
<template>
  <div class="p-page">
    <div class="p-heading">
      <div>
        <h1>MCP 服务</h1>
        <p>查看和接入当前工作空间获准使用的工具。</p>
      </div>
      <Btn class="secondary" :why="busy && '正在读取清单，完成后可刷新'" @click="reload"
        ><RefreshCw />刷新</Btn
      >
    </div>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <CapabilitySearch kind="tool" purpose="browse" />
    <CreationPanel kind="mcp" />
    <DependencyPanel kind="tool" />
    <OnboardingPanel v-if="can('onboarding.readResult')" />
    <section class="p-panel p-stack" aria-label="仓储服务">
      <div class="p-between">
        <h2 class="p-row">
          <Database class="mark" />仓储系统
          <span v-if="catalog?.state === 'ready'" class="p-badge">{{ tools.length }} 个可用工具</span>
        </h2>
        <Btn v-if="gatewayPermissions.some(can)" class="secondary" @click="go('gateway-policy')"
          >管理授权<ExternalLink
        /></Btn>
      </div>
      <p v-if="busy" role="status">正在读取授权范围…</p>
      <p v-else-if="catalog && !tools.length" class="p-muted">
        {{ empty[catalog.state] ?? '服务暂不可用，请联系管理员。' }}
      </p>
      <template v-else-if="tools.length">
        <p class="p-muted">
          工具清单第 {{ catalog?.toolVersion }} 版 · 授权策略第 {{ catalog?.policyVersion }} 版
        </p>
        <article v-for="item in tools" :key="item.tool">
          <div>
            <strong>{{ toolLabels[item.tool] ?? item.tool }}</strong>
            <p class="p-muted">{{ item.tool }} · v{{ item.version }}</p>
          </div>
          <div>
            <span v-for="field in item.fields" :key="field" class="field">{{
              item.tool === 'purchase_fulfillment' && field === 'quantity'
                ? '采购数量'
                : (fieldLabels[field] ?? field)
            }}</span>
          </div>
          <span class="p-muted">{{
            item.tool === 'purchase_fulfillment'
              ? '写入 · 分三步确认'
              : actionPolicy(warehouseAction(item.tool)).intent
                ? '写入 · 须本人确认'
                : '只读'
          }}</span>
        </article>
        <p class="p-row p-muted"><ShieldCheck />具体调用还会核对助手版本、当前身份和企业授权。</p>
      </template>
    </section>
  </div>
</template>
<style scoped>
.mark {
  color: var(--purple);
}
article {
  display: grid;
  grid-template-columns: minmax(170px, 1fr) 3fr auto;
  gap: 12px;
  border-top: 1px solid var(--line);
  padding-top: 16px;
  align-items: center;
}
article p {
  margin-top: 5px;
}
.field {
  display: inline-block;
  border: 1px solid var(--line);
  padding: 3px 7px;
  border-radius: 5px;
  color: var(--soft);
  font-size: 12px;
  margin: 3px;
}
@media (max-width: 850px) {
  article {
    grid-template-columns: 1fr;
  }
}
</style>
