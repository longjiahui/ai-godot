/**
 * resizable（shadcn-vue 封装层，底层 = reka-ui Splitter 分栏原语）。
 * 用法：Group(direction) → Panel(default-size/min-size/max-size) 与 Handle 交替；
 * 二维分割嵌套第二个 Group（方向相异）。布局约束：Group 靠父级链拿确定高度
 * （flex 场景给组挂 flex-1 min-h-0）；面板内容布局写在面板内包裹元素上。
 * 版面分栏用它；浮动窗用 FloatingPanel；画布节点用 NodeResizer——勿混淆。
 */
export { default as ResizableHandle } from './ResizableHandle.vue'
export { default as ResizablePanel } from './ResizablePanel.vue'
export { default as ResizablePanelGroup } from './ResizablePanelGroup.vue'
