extends Node
## 模板内置测试套件（gateway test_run 的判定源）。
## 约定：结束必须打印「TESTS: <passed> passed, <failed> failed」并以
## 0/1 退出；gateway test_run 按退出码 + 摘要行双重判定。

var failures: Array[String] = []
var passed: int = 0

func _ready() -> void:
	run()

func check(cond: bool, name: String) -> void:
	if cond:
		passed += 1
		print("PASS: " + name)
	else:
		failures.append(name)
		print("FAIL: " + name)

func run() -> void:
	var tree := get_tree()

	# T1 场景可实例化，关键节点齐备
	var scene: PackedScene = load("res://scenes/main.tscn")
	check(scene != null, "main.tscn 可加载")
	if scene == null:
		_finish()
		return
	var main: Node2D = scene.instantiate()
	tree.root.add_child(main)
	await tree.process_frame
	await tree.process_frame
	check(main.get_node_or_null("Player") != null, "Main/Player 存在")
	check(main.get_node_or_null("Coins") != null, "Main/Coins 存在")
	check(main.get_node_or_null("HUD/Label") != null, "Main/HUD/Label 存在")
	var coins: Node2D = main.get_node("Coins")
	check(coins.get_child_count() == 3, "初始 3 枚金币（确定性布置）")

	# T2 输入驱动移动（真实 InputMap action → 物理 frame 推进）
	var player: CharacterBody2D = main.get_node("Player")
	var x0: float = player.global_position.x
	Input.action_press("move_right")
	for i in range(12):
		await tree.physics_frame
	Input.action_release("move_right")
	check(player.global_position.x > x0 + 10.0, "按住 move_right 后玩家右移")

	# T3 依次接触全部金币 → 计分 + 胜利（传送至金币位置，物理重叠触发收集）
	var guard := 0
	while not main.won and guard < 8:
		guard += 1
		var remaining := coins.get_children().filter(
			func(c: Node) -> bool: return is_instance_valid(c) and not c.is_queued_for_deletion()
		)
		if remaining.is_empty():
			break
		var target: Area2D = remaining[0]
		player.global_position = target.global_position
		for i in range(30):
			await tree.physics_frame
			if main.score >= 3:
				break
	check(main.score == 3, "三枚金币全部计分（实际 %d）" % main.score)
	check(main.won, "金币全收后进入胜利状态")

	_finish()

func _finish() -> void:
	print("TESTS: %d passed, %d failed" % [passed, failures.size()])
	for f in failures:
		print("  FAILED: " + f)
	get_tree().quit(0 if failures.is_empty() else 1)
