<script setup lang="ts">
import { defineAsyncComponent, ref } from 'vue'
import { FileStack, PanelsTopLeft } from '@lucide/vue'
import { can } from '../../../../../utils/request/platform'
import { current, go, leave } from '../../../../../router/navigation'

const IntakeDesk = defineAsyncComponent(() => import('./IntakeDesk.vue'))
const SiteDesk = defineAsyncComponent(() => import('./SiteDesk.vue'))
const route = current.value.split('/')
const page = ref<'intakes' | 'sites'>(
  can('sites.list') && (route[1] || !can('intakes.list')) ? 'sites' : 'intakes',
)
function open(next: 'intakes' | 'sites') {
  if (page.value === next) return
  if (route[1]) return go('authoring')
  if (leave()) page.value = next
}
</script>
<template>
  <div class="p-page">
    <header class="p-heading">
      <div>
        <h1>材料与个人网页</h1>
        <p>
          {{
            page === 'intakes'
              ? '分批收齐原件，逐份核对后一次交给助手。'
              : '从已完成的任务制作网页，审核通过后供当前空间查看。'
          }}
        </p>
      </div>
      <nav v-if="can('sites.list') && can('intakes.list')" class="p-tabs" aria-label="工作类型">
        <Btn text :aria-pressed="page === 'intakes'" @click="open('intakes')"
          ><FileStack :size="16" aria-hidden="true" />材料清单</Btn
        >
        <Btn text :aria-pressed="page === 'sites'" @click="open('sites')"
          ><PanelsTopLeft :size="16" aria-hidden="true" />个人网页</Btn
        >
      </nav>
    </header>
    <IntakeDesk v-if="page === 'intakes' && can('intakes.list')" />
    <SiteDesk
      v-else-if="page === 'sites' && can('sites.list')"
      :site-id="route[1]"
      :version="Number(route[2])"
    />
  </div>
</template>
