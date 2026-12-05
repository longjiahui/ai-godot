# anfogame · docs 索引

本目录三层结构，按「事实状态」归类；SSOT 原则见 [PLAN.md](../PLAN.md)。

| 层 | 放什么 | 流转 |
|---|---|---|
| `specs/` | **已落盘的事实与规格**：机制与取舍的定稿描述（DESIGN、协议描述、已定稿选型）。只写「仍然为真」；改事实必须与代码/契约同步同一提交 | 报告中的结论定稿后，把长期为真的条目合并进对应 spec |
| `planAndReports/` | **计划与报告**：可行性分析、落地说明、原型交接等「要做/待办」的活文档 | 事项全部落地后移入 `archived/`（可长期为真的结论先并入 specs） |
| `archived/` | **已完成的 planAndReports**，只读存档 | 不再更新 |

## 现存文件

**specs/**
- [DESIGN.md](specs/DESIGN.md) — 机制与取舍的单一事实来源（仓库布局、壳骨架、IPC 契约、收编/配套/契约管线等）
- [gateway-shell-protocol.md](specs/gateway-shell-protocol.md) — gateway ↔ 壳协议描述；契约 SSOT = `apps/gateway/openapi.yml` / `asyncapi.yml` + 生成物（contract:gen/check 管线）
- [clineSDK.md](specs/clineSDK.md) — 壳内 chat agent 运行时选型（Cline SDK，2026-12-01 定稿）
- [assistant-ui/vue.md](specs/assistant-ui/vue.md) — chat 面板 UI 层选型（assistant-ui Vue 绑定，2026-12-01 定稿）
- [sand3d.md](specs/sand3d.md) — sand3d 3D 资产生成模块（gateway 工具面：sand3d_run/sand3d_docs、uv 运行时、监禁与信任模型、vendored docs，2026-12-03 落地）
- [agent-preview.md](specs/agent-preview.md) — agent 预览能力（snapshot_scene/snapshot_asset/game_frame、viewer 渲染进程、图像通道 lift、game_frame 编排，2026-12-04 落地）

**planAndReports/**
- [原型交接-项目选择窗与消息样式-2026-12-02.md](planAndReports/原型交接-项目选择窗与消息样式-2026-12-02.md) — 原型改动清单 + 待补后台功能 + 查漏补缺

**archived/**
- [ai-godot-场景预览可行性分析与落地说明.md](archived/ai-godot-场景预览可行性分析与落地说明.md) — 场景预览（运行式收编）可行性 + 落地说明（2026-12-02 分析；2026-12-06 入口形态调整后全项落地，长期结论已并入 [DESIGN.md §10](specs/DESIGN.md)）

## 相关但不在本目录

- `apps/gateway/docs/protocol.md` — godot-ai 上游 WS 协议规格（file:line 证据），源随实现放在 gateway 包内。
- `vendor/VENDORING.md` — vendored godot-ai 政策；上游工具契约以其自带 `vendor/godot-ai/docs/TOOLS.md` 为准，本仓库不复制。
