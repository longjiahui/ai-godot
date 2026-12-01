extends SceneTree
## headless 测试入口：
##   godot --headless --path <project> --script res://tests/test_runner.gd
## 把 test_suite 挂进树后由其驱动全部断言，退出码 0 = 全部通过。

func _initialize() -> void:
	var suite: Node = preload("res://tests/test_suite.gd").new()
	root.add_child.call_deferred(suite)
