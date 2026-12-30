import { ref } from 'vue'
import { can, principal } from '../../../../utils/request/platform.ts'
import { current } from '../../../../router/navigation.ts'
import { availableAgentTitles } from '../../../workbench/agent/public.ts'
import { listJobs, readJob } from '../client.ts'

export function useCompletedJob() {
  const job = ref<Awaited<ReturnType<typeof readJob>>>()
  const items = ref<Awaited<ReturnType<typeof listJobs>>>([])
  const titles = ref(new Map<string, string>())
  async function loadJob(id?: string) {
    job.value = undefined
    if (id === '') return
    if (!can('jobs.read')) throw new Error('请联系管理员开通本人任务的查看权限。')
    const owner = principal.value
    if (!id && can('jobs.list')) {
      titles.value.clear()
      const jobs = (await listJobs()).filter((item) => item.state === 'succeeded')
      if (principal.value !== owner || !can('jobs.list') || !can('jobs.read')) return
      const names = await availableAgentTitles(jobs)
      if (principal.value !== owner || !can('jobs.list') || !can('jobs.read')) return
      items.value = jobs
      titles.value = names
    }
    const target = id || current.value.split('/')[1] || items.value[0]?.jobId
    if (!target) return
    const result = await readJob(target)
    if (principal.value !== owner || !can('jobs.read')) return
    if (!result.answer) throw new Error('任务还没有最终答案，请选择已完成的任务。')
    job.value = result
    return result
  }
  return { job, items, titles, loadJob }
}
