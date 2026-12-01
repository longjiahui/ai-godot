# minimal-2d · anfogame 最小 2D 模板

最小可玩 2D 游戏（方向键 / WASD 移动方块吃金币，收齐显示 You Win），是
gateway 项目创建（`POST /projects` mode=template）的产出源头。`addons/godot_ai` 插件在创建时由 gateway
从 `vendor/godot-ai` 注入（本目录不携带插件字节，单一事实来源）。

## 结构

- `project.godot` — 640×360、canvas_items 拉伸、四向输入 action（方向键+WASD）、启用 godot_ai 插件
- `scenes/main.tscn` — Main(Player/Coins/HUD) 主场景；金币由脚本确定性布置
- `scenes/coin.tscn` — Area2D 金币（物理重叠触发收集）
- `scripts/main.gd` — 玩法逻辑：计分、收集、胜利判定
- `scripts/player.gd` — CharacterBody2D 四向移动
- `tests/test_runner.gd` — headless 测试入口（SceneTree 脚本）
- `tests/test_suite.gd` — 断言套件（场景结构 / 输入驱动移动 / 收集计分 / 胜利）

## 测试约定（gateway `test_run` 依赖）

```
godot --headless --path <project> --script res://tests/test_runner.gd
```

- 结束行必须为 `TESTS: <passed> passed, <failed> failed`
- 退出码 0 = 全部通过；非 0 或缺摘要行 = 失败
