# anfogame

把「现成的 Godot」变成 agent 一等公民、双驾驶者平等驱动的游戏生成工具。纲领与里程碑见 [PLAN.md](PLAN.md)，机制与取舍见 [docs/DESIGN.md](docs/DESIGN.md)。

## 环境要求

- Windows 10/11 x64
- Node.js 20+（开发用 fnm 管理的 v25 亦可）+ pnpm 10
- stock Godot 4.7.2 与官方 demo（本地工具，不入库）：

```
tools/godot/Godot_v4.7.2-stable_win64.exe      # github.com/godotengine/godot/releases 4.7.2-stable
tools/demos/platformer/                        # godot-demo-projects 2d/platformer（含 project.godot）
```

demo 首次运行前预导入一次（生成 .godot 缓存）：

```
tools/godot/Godot_v4.7.2-stable_win64_console.exe --headless --path tools/demos/platformer --import
```

## 常用命令

```
pnpm install        # 安装依赖（workspace 根）
pnpm dev            # 开发模式启动壳（HMR）
pnpm verify         # build + typecheck + test 一条全量验证
pnpm typecheck      # 仅类型检查
pnpm test           # vitest 单测
```
