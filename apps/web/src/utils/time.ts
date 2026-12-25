import { ref } from 'vue'
export const dateTime = (time: number) =>
  new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(time)
export const now = ref(Date.now())
export function ago(time: number) {
  const d = (now.value - time) / 60000
  if (d < 1) return '刚刚'
  if (d < 60) return Math.floor(d) + ' 分钟前'
  if (d < 1440) return Math.floor(d / 60) + ' 小时前'
  if (d < 1440 * 7) return Math.floor(d / 1440) + ' 天前'
  return dateTime(time).split(' ')[0]
}
export function dateInput(time: number) {
  const d = new Date(time)
  return new Date(time - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
