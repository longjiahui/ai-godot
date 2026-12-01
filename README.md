# anfogame

把「现成的 Godot」变成 agent 一等公民、双驾驶者平等驱动的游戏生成工具。纲领与里程碑见 [PLAN.md](PLAN.md)，机制与取舍见 [docs/DESIGN.md](docs/DESIGN.md)。

## 环境要求

- Windows 10/11 x64
- Node.js 20+（开发用 fnm 管理的 v25 亦可）+ pnpm 10
- **Bun 1.4+**（gateway 运行时；`npm i -g bun` 或 bun.sh 安装器）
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
pnpm verify         # build + 全 workspace typecheck + test 一条全量验证
pnpm typecheck      # 仅类型检查（shell + gateway）
pnpm test           # 单测（shell vitest + gateway bun test）
```

## gateway（M1）

聚合工具面唯一入口：session 记账 / test_run / headless 看护 / godot-ai TS 翻译层；项目管理面（/projects，壳专用）与全局选中项目通道（/selected-project）同在 HTTP 面上。机制见 [docs/DESIGN.md](docs/DESIGN.md)；TS 协议规格见 [apps/gateway/docs/protocol.md](apps/gateway/docs/protocol.md)。

| 工具 | 说明 |
|---|---|
| `test_run` | headless 跑项目内置测试（退出码 + TESTS 摘要双重判定；projectId 缺省 = 全局选中项目） |
| `editor_start` / `editor_stop` / `editor_status` | headless 编辑器看护生命周期（editor_start 同上缺省语义） |
| `editor_call` | godot-ai 插件命令通用翻译（契约 SSOT = 上游 docs/TOOLS.md） |

项目实体管理（创建三模式：minimal-2d 模板 / 空项目 / 登记已有目录；编辑 / 归档 / 删除）走 `/projects` HTTP 面，壳专用（MCP 工具面已不含 project_*，外部 agent 在壳注册的项目上迭代）。HTTP 面鉴权 fail-closed：未设 `ANFOGAME_GATEWAY_TOKEN` 时除 `/health`、`/godot-ai/status` 外全部 401。端口默认 8000（HTTP）/ 9500（WS listener），必须与插件 EditorSetting `godot_ai/http_port` / `godot_ai/ws_port` 一致。

## 壳（M0）

`pnpm dev` 启动 Electron 壳，实机收编官方 demo（`--wid` 机制）。环境变量与收编机制见 [docs/DESIGN.md](docs/DESIGN.md)。
