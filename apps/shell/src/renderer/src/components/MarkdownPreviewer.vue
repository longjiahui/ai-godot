<script setup lang="ts">
/**
 * Markdown 预览器：markdown-it 渲染 + DOMPurify 白名单消毒。
 * 本组件是全工程唯一合法的 v-html sink（管线单点在 lib/markdown.ts）。
 */
import { computed } from 'vue'
import { renderMarkdown } from '@/lib/markdown'

const props = defineProps<{ source: string }>()

const html = computed(() => renderMarkdown(props.source))
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html —— 消毒后内容，唯一合法 sink -->
  <div class="markdown-body" v-html="html" />
</template>

<style scoped>
.markdown-body {
  font-size: 12px;
  line-height: 1.6;
  color: var(--foreground);
  word-break: break-word;
}

.markdown-body :deep(p) {
  margin: 0 0 0.5em;
}

.markdown-body :deep(p:last-child) {
  margin-bottom: 0;
}

.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3),
.markdown-body :deep(h4) {
  margin: 0.8em 0 0.4em;
  font-size: 12px;
  font-weight: 600;
  color: var(--foreground);
}

.markdown-body :deep(h1:first-child),
.markdown-body :deep(h2:first-child),
.markdown-body :deep(h3:first-child),
.markdown-body :deep(p:first-child) {
  margin-top: 0;
}

.markdown-body :deep(ul),
.markdown-body :deep(ol) {
  margin: 0.4em 0;
  padding-left: 1.4em;
}

.markdown-body :deep(li) {
  margin: 0.15em 0;
}

.markdown-body :deep(code) {
  padding: 0.1em 0.35em;
  border-radius: 3px;
  background: var(--muted);
  font-family: var(--font-mono);
  font-size: 11px;
}

.markdown-body :deep(pre) {
  margin: 0.5em 0;
  padding: 0.6em 0.8em;
  border-radius: 4px;
  background: var(--muted);
  overflow-x: auto;
}

.markdown-body :deep(pre code) {
  padding: 0;
  background: transparent;
}

.markdown-body :deep(blockquote) {
  margin: 0.5em 0;
  padding-left: 0.75em;
  border-left: 2px solid var(--border);
  color: var(--muted-foreground);
}

.markdown-body :deep(a) {
  color: var(--primary);
  text-underline-offset: 2px;
}
</style>
