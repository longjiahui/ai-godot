# empty · 极简空项目模板

- 仅 `project.godot` + 空主场景 `scenes/main.tscn`；**无测试骨架、无脚本**。
- godot-ai 插件由 gateway 在创建时从 `vendor/godot-ai` 注入（与 minimal-2d 同机制），模板不携带插件字节。
- 创建链 = 复制 + 注入 + headless import（跳过 boot 冒烟）：`test_run` 需要项目内 `res://tests/test_runner.gd`，
  本模板不含——对该项目跑测试前先由 agent 生成测试骨架（判定 = 退出码 0 + `TESTS:` 摘要行 + passed>0）。
