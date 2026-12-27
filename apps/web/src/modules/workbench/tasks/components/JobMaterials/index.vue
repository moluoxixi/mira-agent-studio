<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { BookOpen, Download } from '@lucide/vue'
import type { JobCitation, JobDetail, JobFile } from '@mira/contracts/jobs/platform'
import { useOperation } from '../../../../../composables/useOperation'
import { can, principal } from '../../../../../utils/request/platform'
import { download } from '../../../../../utils/files/download'
import { resolveCitation } from '../../../../resources/knowledge/public'
import { jobFile, transcript } from '../../client'

const props = defineProps<{ job: JobDetail }>()
const { busy, error, run } = useOperation()
const opened = ref<{ citationId: string; text: string }>()
const canExport = computed(
  () =>
    can('jobs.export') &&
    props.job.channel === 'chat' &&
    ['succeeded', 'failed', 'rejected', 'cancelled'].includes(props.job.state),
)
const controller = new AbortController()
const { signal } = controller
onBeforeUnmount(() => controller.abort())

function openCitation(item: JobCitation) {
  const close = opened.value?.citationId === item.citationId
  opened.value = undefined
  if (close) return
  return run(async () => {
    const hit = await resolveCitation(item.citationId, signal)
    if (hit.citationId !== item.citationId || hit.title !== item.title)
      throw Error('引用版本已改变，请刷新核对')
    opened.value = hit
  })
}

function save(file?: JobFile) {
  const user = principal.value,
    job = props.job
  return run(async () => {
    const content = file ? await jobFile(job.jobId, file, signal) : await transcript(job, signal)
    if (!signal.aborted && user === principal.value && job === props.job)
      download(file?.name ?? '对话记录-第' + job.round + '轮.txt', content)
  })
}
</script>

<template>
  <section
    v-if="job.citations?.length || job.files?.length || canExport"
    aria-label="引用与原件"
    class="p-stack"
  >
    <div v-if="job.citations?.length && can('knowledge.citation')" class="p-row">
      <Btn
        v-for="source in job.citations"
        :key="source.citationId"
        class="secondary"
        :aria-expanded="opened?.citationId === source.citationId"
        :why="busy && '正在核对来源，请稍候'"
        @click="openCitation(source)"
      >
        <BookOpen />{{ source.title }}
      </Btn>
    </div>
    <blockquote v-if="opened" class="p-panel">{{ opened.text }}</blockquote>
    <div v-if="job.files?.length || canExport" class="p-row">
      <Btn
        v-for="file in job.files"
        :key="file.fileId"
        class="secondary"
        :why="!can('jobs.download') ? '请向管理员申请原件下载权限' : busy && '正在核对内容，请稍候'"
        @click="save(file)"
      >
        <Download />{{ file.name }}
      </Btn>
      <Btn v-if="canExport" class="secondary" :why="busy && '正在核对内容，请稍候'" @click="save()">
        <Download />导出对话至本轮
      </Btn>
    </div>
    <p v-if="error" role="alert" class="p-error">{{ error }}</p>
  </section>
</template>

<style scoped>
blockquote {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
