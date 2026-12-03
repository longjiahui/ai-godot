# anfogame

把「现成的 Godot」变成 agent 一等公民、双驾驶者平等驱动的游戏生成工具。纲领与里程碑见 [PLAN.md](PLAN.md)，机制与取舍见 [docs/specs/DESIGN.md](docs/specs/DESIGN.md)。

## 环境要求

- Windows 10/11 x64
- Node.js 20+（开发用 fnm 管理的 v25 亦可）+ pnpm 10
- **Bun 1.4+**（gateway 运行时；`npm i -g bun` 或 bun.sh 安装器）
- **uv**（sand3d 3D 资产模块运行时；`npm i -g uv` 不适用，按 [uv 安装](https://docs.astral.sh/uv/getting-started/installation/) 或 `pip install uv`；首次用 3D 资产前跑 `pnpm sand3d:setup`）
- stock Godot 4.7.2 与官方 demo（本地工具，不入库）：

```
tools/godot/Godot_v4.7.2-stable_win64.exe      # github.com/godotengine/godot/releases 4.7.2-stable
tools/demos/platformer/                        # godot-demo-projects 2d/platformer（含 project.godot）
```

demo 首次运行前预导入一次（生成 .godot 缓存）：

```
tools/godot/Godot_v4.7.2-stable_win64_console.exe --headless --path tools/demos/platformer --import
```

vendored godot-ai 为 git submodule，克隆后复原一次：

```
git submodule update --init vendor/godot-ai
```

## 常用命令

```
pnpm install        # 安装依赖（workspace 根）
pnpm dev            # 开发模式启动壳（HMR）
pnpm gateway:dev    # 启动 gateway HTTP 面（127.0.0.1:8000）
pnpm gateway:mcp    # gateway MCP stdio 面（外部 agent 接入）
pnpm sand3d:setup   # sand3d 3D 资产环境（uv + Python 3.13 + sand3d/bpy wheel ~300MB；幂等）
pnpm verify         # build + 全 workspace typecheck + test 一条全量验证
pnpm typecheck      # 仅类型检查（shell + gateway）
pnpm test           # 单测（shell vitest + gateway bun test）
```

## gateway（M1）

**项目配套聚合面**（gateway boot env 绑定单项目，随项目启动）：session 记账 / test_run / headless 看护 / godot-ai TS 翻译层。机制见 [docs/specs/DESIGN.md](docs/specs/DESIGN.md)；TS 协议规格见 [apps/gateway/docs/protocol.md](apps/gateway/docs/protocol.md)。

| 工具 | 说明 |
|---|---|
| `test_run` | headless 跑项目内置测试（退出码 + TESTS 摘要双重判定；恒作用于 boot 绑定项目） |
| `editor_start` / `editor_stop` / `editor_status` | headless 编辑器看护生命周期（editor_start 同上绑定） |
| `editor_call` | godot-ai 插件命令通用翻译（契约 SSOT = 上游 docs/TOOLS.md） |
| `editor_docs` | 按需读 godot-ai vendored 上游文档：tools 全命令清单+用法 / tool-surface 命令名映射 / testing / animation-recipes / shader / visual-shader / index（原位读 submodule 内 docs，零复制） |
| `sand3d_run` | sand3d 程序 → 3D 资产导出（GLB/obj/stl 落项目 assets）+ Cycles 预览 PNG（前置 `pnpm sand3d:setup`；机制见 [docs/specs/sand3d.md](docs/specs/sand3d.md)） |
| `sand3d_docs` | 按需读 sand3d vendored 官方文档（api 词汇表 / guidelines 组装规则 / guides 技巧篇目） |

项目管理（创建三模式：minimal-2d 模板 / 空项目 / 登记已有目录；编辑 / 移除出列表）在**壳 manager 页**（主进程注册表，项目即目录：元数据 `<项目>/.anfogame/project.json`，配套数据随项目）。多项目并行 = 多 gateway 实例（壳按实例分配端口；编辑器端口经插件注入补丁的 env 对齐）。外部 MCP 接入需按项目设 env：`ANFOGAME_GODOTAI_HTTP_PORT/WS_PORT`、`ANFOGAME_ACTIVE_PROJECT_ID/PATH`、`ANFOGAME_GATEWAY_DB`。HTTP 面鉴权 fail-closed：未设 `ANFOGAME_GATEWAY_TOKEN` 时除 `/health`、`/godot-ai/status` 外全部 401。

## 壳（M0）

`pnpm dev` 启动 Electron 壳，实机收编官方 demo（`--wid` 机制）。环境变量与收编机制见 [docs/specs/DESIGN.md](docs/specs/DESIGN.md)。
