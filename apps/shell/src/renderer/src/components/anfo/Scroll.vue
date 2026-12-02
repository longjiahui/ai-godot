<!-- anfo 自研基础组件（区别于 CLI 生成的 src/components/ui/，可自由定制）。
     滚动容器 + 自绘 overlay 细滚动条（宽 6px，胶囊滑块）：原生
     ::-webkit-scrollbar / scrollbar-color 由 UA 绘制，不支持 CSS transition，
     做不了「默认隐藏、hover 时 opacity 渐显渐隐」，故隐藏原生滚动条、自绘滑块。
     轴（axis prop）：'y' 纵向（默认，向后兼容）/ 'x' 横向 / 'both' 双轴——
     各自按需渲染滑块条（纵向右缘、横向下缘）。
     滚轮路由（viewport 级拦截，规则按需求固定）：
     - 仅一轴可滚 → 滚轮恒滚该轴（deltaY 平移到 scrollLeft）；
     - 双轴可滚 → 滚轮 = 垂直（交给原生，含触控板 deltaX 手势），shift+滚轮 = 水平
       （显式 preventDefault 接管，兼容原生不映射 shift+滚轮的浏览器）；
     - ctrl/⌘+滚轮一律不拦截（保留给页面级手势，如时间轴缩放）；
     - 到达边界时放行（不 preventDefault），保留外层滚动链传递。
     显隐规则：容器内有指针活动（移动/拖拽）或滚动中整条保持可见；滑块颜色
     态（primary↔灰）随状态平滑过渡；指针停止活动（不动）或离开容器
     （不 hover）后整条才渐隐。
     视觉（滑块三态）：常态半透明灰、悬停加深、拖拽态 primary 纯色
     （--primary，随主题亮暗自动切换），轨道透明；颜色一律消费语义 token
     （muted-foreground / primary），不写死颜色，深色模式自动适配。
     已知取舍：触屏设备无 hover，滑块不显示（直接手势滚动）；键盘滚动仍生效
     （视口为原生滚动）但滑块不跟随显示；track 不拦截点击（仅 6px 滑块条可
     拖拽），不做「点击轨道跳页」。
     使用约定：尺寸约束（max-h-* / flex-1 min-h-0 / h-*）与定位类放根节点
     class，内部布局（v / gap / grid）放 slot 内容自己的包裹元素；内边距
     （px-*/py-*）放 viewportClass（滑块条贴根节点边缘，不随内边距内缩）。 -->
<script setup lang="ts">
import type { HTMLAttributes } from 'vue'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { cn } from '@/lib/utils'

type Axis = 'y' | 'x' | 'both'

interface Props {
  class?: HTMLAttributes['class']
  /** 视口（实际滚动元素）的辅助类：只放内边距（px-* / py-*）等非布局类；
        v / gap / grid 等布局类放 slot 内容自己的包裹元素——滚动容器兼作 grid
        容器时内容超高会压塌行尺寸、方格互相重叠（封面候选网格回归教训），
        勿把布局类挂这里；尺寸约束类（max-h-* / flex-1 / h-*）仍放根节点 class */
  viewportClass?: HTMLAttributes['class']
  /** 滚动轴：'y' 纵向（默认）/ 'x' 横向 / 'both' 双轴 */
  axis?: Axis
}

const props = withDefaults(defineProps<Props>(), { axis: 'y' })

// 滚动事件再抛出（AutoScrollView 等需要监听视口滚动的封装件消费）
const emit = defineEmits<{ scroll: [] }>()

const viewportRef = ref<HTMLElement | null>(null)
// 滑块几何以 style 内联驱动（随内容/滚动实时变化，不适合 class 表达）
interface ThumbGeom {
  size: number
  offset: number
}
const vScrollable = ref(false)
const hScrollable = ref(false)
const vThumb = ref<ThumbGeom>({ size: 0, offset: 0 })
const hThumb = ref<ThumbGeom>({ size: 0, offset: 0 })
const dragging = ref(false)

// 显隐状态机：可见 = 拖拽中 / 滚动中（短暂延时）/ 交互中（容器内有指针
// 活动）。交互期间整条保持可见；颜色态（primary↔灰）由滑块自身过渡；
// 指针停止活动（不动）或离开容器（不 hover）后整条才渐隐
const interacting = ref(false)
const scrolling = ref(false)
const visible = computed(() => dragging.value || scrolling.value || interacting.value)

// 滑块规格：6px 胶囊；最小长度防止内容超长时滑块缩成一点
const THUMB_WIDTH = 6
const THUMB_MIN_SIZE = 24
// 滑块条距视口边缘的留白（两端各一）
const TRACK_INSET = 3
// 滚动停止后滑块再保持可见的时长 / 指针停止活动后视为空闲的时长
const SCROLL_VISIBLE_MS = 600
const IDLE_MS = 1000
let scrollTimer: number | null = null
let idleTimer: number | null = null

// 容器内任何指针活动都刷新空闲计时：移动/悬停期间滑块保持可见，
// 停顿 IDLE_MS 后整条渐隐
function bumpActivity() {
  interacting.value = true
  if (idleTimer != null) clearTimeout(idleTimer)
  idleTimer = window.setTimeout(() => {
    interacting.value = false
  }, IDLE_MS)
}

/** 由滚动尺寸/可视尺寸/滚动位置算滑块几何；不可滚返回 null */
function geomOf(scrollSize: number, clientSize: number, scrollPos: number): ThumbGeom | null {
  const trackSize = clientSize - 2 * TRACK_INSET
  if (scrollSize <= clientSize || trackSize <= 0) return null
  const maxScroll = scrollSize - clientSize
  const size = Math.max(THUMB_MIN_SIZE, Math.floor((clientSize / scrollSize) * trackSize))
  return {
    size,
    // 滑块可移动范围小于滚动范围（因最小长度下限），按比例映射防滑块溢出轨道
    offset: TRACK_INSET + (scrollPos / maxScroll) * (trackSize - size),
  }
}

function update() {
  const el = viewportRef.value
  if (!el) return
  if (props.axis !== 'x') {
    vThumb.value = geomOf(el.scrollHeight, el.clientHeight, el.scrollTop) ?? { size: 0, offset: 0 }
    vScrollable.value = vThumb.value.size > 0
  } else {
    vScrollable.value = false
  }
  if (props.axis !== 'y') {
    hThumb.value = geomOf(el.scrollWidth, el.clientWidth, el.scrollLeft) ?? { size: 0, offset: 0 }
    hScrollable.value = hThumb.value.size > 0
  } else {
    hScrollable.value = false
  }
}

// ---- 拖拽：pointerdown 后 move/up 挂 document——指针移出滑块甚至窗口外
// 仍持续跟踪、松开即结束，不依赖 setPointerCapture（capture 在 pointercancel
// 时被隐式释放，之后 release 会抛 NotFoundError 等边界）----
let dragAxis: 'y' | 'x' = 'y'
let dragStartPos = 0
let dragStartScroll = 0

function onThumbPointerDown(event: PointerEvent, axis: 'y' | 'x') {
  const el = viewportRef.value
  if (!el || event.button !== 0) return
  event.preventDefault() // 防止拖拽触发文本选中
  dragging.value = true
  dragAxis = axis
  dragStartPos = axis === 'y' ? event.clientY : event.clientX
  dragStartScroll = axis === 'y' ? el.scrollTop : el.scrollLeft
  document.addEventListener('pointermove', onDocumentPointerMove)
  document.addEventListener('pointerup', onDocumentPointerUp)
  document.addEventListener('pointercancel', onDocumentPointerUp)
}

function onDocumentPointerMove(event: PointerEvent) {
  const el = viewportRef.value
  if (!dragging.value || !el) return
  const vertical = dragAxis === 'y'
  const scrollSize = vertical ? el.scrollHeight : el.scrollWidth
  const clientSize = vertical ? el.clientHeight : el.clientWidth
  const maxScroll = scrollSize - clientSize
  if (maxScroll <= 0) return
  const trackSize = clientSize - 2 * TRACK_INSET
  const size = vertical ? vThumb.value.size : hThumb.value.size
  const thumbMoveRange = trackSize - size
  // 滑块可移动范围可能为 0（内容极长时），此时拖拽无意义，守卫除零
  if (thumbMoveRange <= 0) return
  const pos = vertical ? event.clientY : event.clientX
  const next = dragStartScroll + ((pos - dragStartPos) / thumbMoveRange) * maxScroll
  if (vertical) el.scrollTop = next
  else el.scrollLeft = next
}

function onDocumentPointerUp() {
  if (!dragging.value) return
  dragging.value = false
  document.removeEventListener('pointermove', onDocumentPointerMove)
  document.removeEventListener('pointerup', onDocumentPointerUp)
  document.removeEventListener('pointercancel', onDocumentPointerUp)
}

/** 滚轮路由（见文件头规则）。滑块条拦截了指针事件且不是滚动元素，滚轮
 *  事件不会原生作用于视口，故挂同一处理器手动转发。 */
function onViewportWheel(event: WheelEvent) {
  const el = viewportRef.value
  if (!el) return
  // ctrl/⌘+滚轮保留给页面级手势（缩放等），不拦截不滚动
  if (event.ctrlKey || event.metaKey) return
  const canY = vScrollable.value
  const canX = hScrollable.value
  // 仅纵向可滚：交给浏览器原生（含触控板手势与滚动链传递），不拦截
  if (!canX) return
  // 双轴下普通滚轮 = 原生垂直滚动（含触控板 deltaX 手势）；shift+滚轮
  // 显式接管为水平（部分浏览器原生不映射）
  if (canY && !event.shiftKey) return
  // 触控板横向手势（deltaX 已带值且非 shift）：原生已滚水平，不重复加算
  if (!event.shiftKey && event.deltaX !== 0) return
  const delta = event.deltaY !== 0 ? event.deltaY : event.deltaX
  const maxScroll = el.scrollWidth - el.clientWidth
  // 已到水平边界：放行给外层滚动链
  if ((delta > 0 && el.scrollLeft >= maxScroll - 0.5) || (delta < 0 && el.scrollLeft <= 0.5)) {
    return
  }
  event.preventDefault()
  el.scrollLeft += delta
}

// 滑块条上的滚轮手动转发（视口外，无原生作用目标）：垂直滑块转发垂直、
// 水平滑块转发水平；preventDefault 防止浏览器再交给别处造成双重滚动
function onVThumbWheel(event: WheelEvent) {
  const el = viewportRef.value
  if (!el) return
  event.preventDefault()
  el.scrollTop += event.deltaY
}

function onHThumbWheel(event: WheelEvent) {
  const el = viewportRef.value
  if (!el) return
  event.preventDefault()
  el.scrollLeft += event.deltaY !== 0 ? event.deltaY : event.deltaX
}

// ---- 内容/尺寸变化重算 ----
// ResizeObserver 观察视口与全部元素子节点（子节点增减时在 MutationObserver
// 里重挂，让新节点也被观察）；文本节点尺寸变化由 MutationObserver 的
// characterData 覆盖（参照 AutoScrollView 先例）
let resizeObserver: ResizeObserver | null = null
let mutationObserver: MutationObserver | null = null

function observeChildren() {
  const el = viewportRef.value
  if (!el || !resizeObserver) return
  for (const child of el.children) {
    if (child instanceof Element) resizeObserver.observe(child)
  }
}

function onMutation() {
  observeChildren()
  update()
}

onMounted(() => {
  const el = viewportRef.value
  if (!el) return
  resizeObserver = new ResizeObserver(update)
  resizeObserver.observe(el)
  observeChildren()
  mutationObserver = new MutationObserver(onMutation)
  mutationObserver.observe(el, {
    childList: true,
    subtree: true,
    characterData: true,
  })
  update()
})

onBeforeUnmount(() => {
  // 拖拽中途卸载：摘掉 document 级监听
  onDocumentPointerUp()
  if (scrollTimer != null) clearTimeout(scrollTimer)
  if (idleTimer != null) clearTimeout(idleTimer)
  resizeObserver?.disconnect()
  resizeObserver = null
  mutationObserver?.disconnect()
  mutationObserver = null
})

function scrollTo(options: ScrollToOptions) {
  viewportRef.value?.scrollTo(options)
}

function scrollBy(options: ScrollToOptions) {
  viewportRef.value?.scrollBy(options)
}

function onViewportScroll() {
  update()
  emit('scroll')
  // 滚动中短暂保持可见（未 hover 或被松开抑制时，滚轮/键盘滚动也能看到滑块）
  scrolling.value = true
  if (scrollTimer != null) clearTimeout(scrollTimer)
  scrollTimer = window.setTimeout(() => {
    scrolling.value = false
  }, SCROLL_VISIBLE_MS)
}

// 视口元素一并暴露：AutoScrollView 等封装件需直接操作 scrollTop / 读
// scrollHeight；defineExpose 的 ref 经实例访问时自动解包
defineExpose({ scrollTo, scrollBy, recalc: update, viewport: viewportRef })

const rootClass = computed(() => cn('relative overflow-hidden group/scroll', props.class))

const viewportClass = computed(() => cn(props.viewportClass))
</script>

<template>
  <div
    :class="rootClass"
    :data-axis="axis"
    data-slot="scroll"
    @pointerenter="bumpActivity"
    @pointermove="bumpActivity"
  >
    <div
      ref="viewportRef"
      :class="viewportClass"
      class="anfo-scroll__viewport"
      @scroll="onViewportScroll"
      @wheel="onViewportWheel"
    >
      <slot />
    </div>
    <div
      v-if="vScrollable"
      class="anfo-scroll__track"
      :data-dragging="dragging || undefined"
      :data-visible="visible || undefined"
    >
      <div
        class="anfo-scroll__thumb"
        :style="{
          height: `${vThumb.size}px`,
          transform: `translateY(${vThumb.offset}px)`,
          width: `${THUMB_WIDTH}px`,
        }"
        @pointerdown="onThumbPointerDown($event, 'y')"
        @wheel="onVThumbWheel"
      />
    </div>
    <div
      v-if="hScrollable"
      class="anfo-scroll__track anfo-scroll__track--h"
      :data-dragging="dragging || undefined"
      :data-visible="visible || undefined"
    >
      <div
        class="anfo-scroll__thumb"
        :style="{
          width: `${hThumb.size}px`,
          transform: `translateX(${hThumb.offset}px)`,
          height: `${THUMB_WIDTH}px`,
        }"
        @pointerdown="onThumbPointerDown($event, 'x')"
        @wheel="onHThumbWheel"
      />
    </div>
  </div>
</template>

<style scoped>
.anfo-scroll__viewport {
  height: 100%;
  /* max-h-* 场景父高不定，h-full 失效，靠继承 max-height 钳制；
       flex-1 min-h-0 场景父高确定，靠 h-full 撑满——两者双保险 */
  max-height: inherit;
  overflow-y: auto;
  overflow-x: hidden;
  overscroll-behavior: contain;
  scrollbar-width: none;
}
.anfo-scroll__viewport::-webkit-scrollbar {
  display: none;
}

[data-axis='x'] .anfo-scroll__viewport {
  overflow-y: hidden;
  overflow-x: auto;
}
[data-axis='both'] .anfo-scroll__viewport {
  overflow-x: auto;
}

.anfo-scroll__track {
  position: absolute;
  top: 0;
  bottom: 0;
  right: 3px;
  width: 6px;
  pointer-events: none;
  opacity: 0;
  /* 隐藏加 150ms 延迟：鼠标掠过容器时不闪烁；hover 时 delay 归零立即渐显 */
  transition: opacity 200ms ease;
  transition-delay: 150ms;
}
.anfo-scroll__track--h {
  top: auto;
  right: auto;
  bottom: 3px;
  left: 0;
  width: auto;
  height: 6px;
}
.anfo-scroll__track[data-visible] {
  opacity: 1;
  transition-delay: 0s;
}

.anfo-scroll__thumb {
  position: absolute;
  top: 0;
  left: 0;
  border-radius: 9999px;
  pointer-events: auto;
  cursor: default;
  background: var(--muted-foreground);
  opacity: 0.35;
  /* background-color 可参与 transition：拖拽态灰→primary 纯色平滑过渡 */
  transition: opacity 200ms ease, background-color 200ms ease;
}
.anfo-scroll__track:hover .anfo-scroll__thumb {
  opacity: 0.6;
}
.anfo-scroll__track[data-dragging] .anfo-scroll__thumb {
  opacity: 1;
  background: var(--primary);
}
</style>
