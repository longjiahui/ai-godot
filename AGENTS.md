# AGENTS.md

AI agent 在本仓库工作的协作约定。

## shadcn-vue 组件层定制规则

`apps/shell/src/renderer/src/components/ui/` 是 shadcn-vue CLI 的生成与维护层（CLI 配置：`apps/shell/components.json`），视为上游生成物，规则如下：

1. **禁止原地修改**：不修改 `ui/**` 下任何已生成文件的实现——不加 props、不改基类 class、不打补丁。
2. **定制 = 新建组件 + 组合 shadcn 组件实现**：需要新行为 / 新变体时，在 `components/anfo/`（自研基础件）或业务组件目录**新建组件**，内部 import 对应 shadcn 组件进行包装实现；shadcn 生成件保持官方原样。
3. **允许新增**：项目缺失的组件件可经 CLI 生成或按 shadcn 形态手写**新增**到 `ui/`（新增 ≠ 修改，如 `ui/table`）；一旦落盘，即受规则 1 约束。
4. **class 覆写优先**：调用点经 `cn`（clsx + tailwind-merge）覆写样式永远是第一手段，组件不动。

**动机**：shadcn-vue CLI 的 update / 再生成会无条件覆盖 `ui/` 目录——任何手工补丁都会在升级时丢失或制造冲突；把定制收敛到自有组件层（anfo/ 与业务组件），升级面保持干净。

**示例**：表格 sticky 表头——不改 `TableHeader.vue`，调用点写 `<TableHeader class="sticky top-0 z-10 bg-card">`；该定制需要跨场景复用时，在 `anfo/` 新建包装组件实现。

## 渲染层视觉基线

壳 renderer 的视觉基线以 `apps/shell/components.json` 与 `apps/shell/src/renderer/src/assets/main.css` 为准，细则见 `docs/specs/DESIGN.md §9`：

- **圆角族保留**（`--radius: 0.625rem`，sm 8 / md 10 / lg 12）：**不做方角化**；"方角 / 极小圆角"方向的重设计须先与用户确认，不得当作默认执行。
- **字体分工**：正文 = Inter（`--font-sans`）；mono 只用于代码块、路径、端口与数值。
- **文档跟随实现**：`components.json` 的 `style` 变更时同步改 `docs/specs/DESIGN.md §9` 与 `main.css` 头注释；禁止在文档里写与配置不符的风格名（此前的 `reka-lyra` / 方角 / mono 描述即属此类错误）。
