/** Scroll 实例的模板 ref 访问形状（defineExpose 成员经实例访问自动解包后）。
 *  与 Scroll.vue 的 defineExpose 对应维护；消费方 `ref<ScrollExposed | null>`
 *  引用，取代各自手写的镜像接口。 */
export interface ScrollExposed {
  scrollTo: (options: ScrollToOptions) => void
  scrollBy: (options: ScrollToOptions) => void
  /** 重算滑块几何（内容尺寸变化且未被内部 observer 覆盖时手工触发） */
  recalc: () => void
  /** 视口元素（直接操作 scrollTop / 读 scrollHeight 等） */
  viewport: HTMLElement | null
}
