<script lang="ts">
import { h } from 'vue'
import { setCustomComponents, type ImageNodeProps } from 'markstream-vue'

// Opening a reply must not send requests to model-supplied image URLs.
setCustomComponents('mira-chat', {
  image: ({ node }: ImageNodeProps) => h('span', node.alt || '图片'),
})
</script>

<script setup lang="ts">
import MarkdownRender from 'markstream-vue'
import 'markstream-vue/index.css'

defineProps<{ content: string; final: boolean }>()
</script>

<template>
  <MarkdownRender
    class="answer"
    mode="chat"
    custom-id="mira-chat"
    html-policy="escape"
    :render-code-blocks-as-pre="true"
    :content="content"
    :final="final"
  />
</template>

<style scoped>
.answer {
  --ms-flow-paragraph-y: 0.6em;
  --ms-flow-list-y: 0.5em;
  --ms-flow-table-y: 0.75em;
  --ms-flow-codeblock-y: 0.75em;
  --ms-flow-heading-2-mt: 1em;
  --ms-flow-heading-3-mt: 0.8em;
}
.answer :deep(.node-slot:first-child > .node-content > :first-child) {
  margin-top: 0;
}
</style>
