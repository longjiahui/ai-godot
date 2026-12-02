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
  font-size: 13px;
  line-height: 1.65;
  color: var(--foreground);
  word-break: break-word;
}

.markdown-body :deep(p) {
  margin: 0 0 0.6em;
}

.markdown-body :deep(p:last-child) {
  margin-bottom: 0;
}

.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3),
.markdown-body :deep(h4) {
  margin: 0.9em 0 0.45em;
  font-size: 13px;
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
  margin: 0.45em 0;
  padding-left: 1.4em;
}

.markdown-body :deep(li) {
  margin: 0.2em 0;
}

.markdown-body :deep(strong) {
  font-weight: 600;
  color: var(--foreground);
}

.markdown-body :deep(code) {
  padding: 0.1em 0.35em;
  border-radius: 3px;
  background: var(--muted);
  font-family: var(--font-mono);
  font-size: 12px;
}

.markdown-body :deep(pre) {
  margin: 0.6em 0;
  padding: 0.7em 0.9em;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--muted);
  overflow-x: auto;
}

.markdown-body :deep(pre code) {
  padding: 0;
  background: transparent;
  font-size: 12px;
}

.markdown-body :deep(table) {
  margin: 0.6em 0;
  border-collapse: collapse;
  font-size: 12px;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  border: 1px solid var(--border);
  padding: 0.35em 0.6em;
  text-align: left;
}

.markdown-body :deep(th) {
  background: var(--muted);
  font-weight: 600;
}

.markdown-body :deep(hr) {
  margin: 1em 0;
  border: 0;
  border-top: 1px solid var(--border);
}

.markdown-body :deep(img) {
  max-width: 100%;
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
