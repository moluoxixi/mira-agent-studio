<script setup lang="ts">
import { NTable } from 'naive-ui'
import { onMounted, ref } from 'vue'
import { RefreshCw } from '@lucide/vue'
import { go } from '../../../../../router/navigation'
import { can } from '../../../../../utils/request/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { SuiteMatrix } from '../../../environments/ui'
import { environmentCatalog, engines, providers, type Catalog } from '../../../environments/public'

const manage = can('runtime.configure') || can('runtime.bind')
const data = ref<Catalog>()
const { busy, run, error } = useOperation()
function refresh() {
  return run(async () => {
    data.value = undefined
    data.value = await environmentCatalog()
  })
}
onMounted(refresh)
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>环境目录</h1>
        <p>为助手选用已绑定的环境。每个环境固定使用一个修订。</p>
      </div>
      <div class="p-row">
        <Btn :why="busy && '请等待目录更新完成'" @click="refresh"
          ><RefreshCw :size="15" aria-hidden="true" />刷新</Btn
        >
        <Btn v-if="manage" type="primary" @click="go('environments')">查看全部运行组合</Btn>
      </div>
    </header>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
    <p v-if="busy" role="status">正在更新目录…</p>
    <template v-if="data">
      <section class="p-stack p-panel">
        <div class="p-row p-between">
          <h2>当前空间可用</h2>
          <span class="p-muted"
            >{{ data.rehearsal ? '本地演练' : '正式运行' }} · {{ data.bindings.length }} 个环境</span
          >
        </div>
        <p v-if="!data.bindings.length" class="p-muted">
          还没有可用的环境。请联系管理员核验、发布并绑定运行组合。
        </p>
        <div v-else class="p-table">
          <NTable>
            <thead>
              <tr>
                <th>环境</th>
                <th>运行组合</th>
                <th>固定修订</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="binding of data.bindings" :key="binding.environmentId">
                <td>
                  <strong>{{ binding.environmentId }}</strong>
                  <div v-if="manage">
                    <Btn
                      text
                      :aria-label="'查看组合 · ' + binding.environmentId"
                      @click="go('environments/' + binding.suiteId + '/' + binding.revision)"
                      >查看组合</Btn
                    >
                  </div>
                </td>
                <td>
                  {{ binding.suiteId }} ·
                  {{ providers[data.suites.find((s) => s.suiteId === binding.suiteId)!.provider] }} ·
                  {{ engines[data.suites.find((s) => s.suiteId === binding.suiteId)!.engine] }}
                </td>
                <td>{{ binding.revision }}</td>
              </tr>
            </tbody>
          </NTable>
        </div>
      </section>
      <SuiteMatrix :catalog="data" />
    </template>
  </div>
</template>
