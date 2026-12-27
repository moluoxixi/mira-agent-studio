<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { useOperation } from '../../../../../composables/useOperation.ts'
import { receivedPage, receiveAnswer, type Received } from '../../recipients.ts'

const { run, busy, error } = useOperation()
const items = ref<Received[]>([])
const more = ref(false)
const answer = ref<{ id: string; text: string }>()
const stamp = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'medium', hour12: false })

function load(append = false) {
  return run(async () => {
    answer.value = undefined
    const older = append ? items.value : []
    items.value = []
    more.value = false
    const page = await receivedPage(older.at(-1)?.deliveryId)
    items.value = [...older, ...page.items]
    more.value = page.more
  })
}
function open(id: string) {
  if (!items.value.some((item) => item.deliveryId === id)) return
  return run(async () => {
    answer.value = undefined
    const text = await receiveAnswer(id)
    answer.value = { id, text }
  })
}
onMounted(() => load())
</script>

<template>
  <section class="p-panel p-stack" :aria-busy="busy" aria-labelledby="received-caption">
    <div class="p-between">
      <h2 id="received-caption">收到的答复</h2>
      <Btn class="secondary" :why="busy && '正在核对收件资格，请稍候。'" @click="load()">更新收件箱</Btn>
    </div>
    <p class="p-muted">只可查看指定给你的最终答复。打开时会重新核对当前空间和收件权限。</p>
    <p v-if="error" class="p-error" role="alert">{{ error }}</p>
    <p v-if="!busy && !error && !items.length" class="p-muted">当前空间还没有可查看的答复。</p>
    <article v-for="item in items" :key="item.deliveryId" class="p-stack received">
      <div class="p-between">
        <div>
          <strong>答复 {{ item.deliveryId.slice(-8) }}</strong>
          <p class="p-muted">{{ stamp.format(item.completedMs) }} 完成</p>
        </div>
        <Btn
          v-if="answer?.id === item.deliveryId"
          class="secondary"
          :why="busy && '正在更新答复，请稍候。'"
          @click="answer = undefined"
          >收起答复</Btn
        >
        <Btn
          v-else
          class="secondary"
          :why="busy && '正在核对收件资格，请稍候。'"
          @click="open(item.deliveryId)"
          >查看答复</Btn
        >
      </div>
      <p v-if="answer?.id === item.deliveryId" class="result">{{ answer.text }}</p>
    </article>
    <div v-if="more" class="p-row">
      <Btn class="secondary" :why="busy && '正在读取当前页，请稍候。'" @click="load(true)">更多答复</Btn>
    </div>
  </section>
</template>

<style scoped>
.received {
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
.result {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--lav);
  border-radius: 12px;
  padding: 14px;
  line-height: 1.8;
}
</style>
