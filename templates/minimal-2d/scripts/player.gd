extends CharacterBody2D
## 方向键 / WASD 驱动的最小玩家。物理体（加入 "player" 组）可被金币 Area2D 探测。

const SPEED: float = 160.0

func _ready() -> void:
	add_to_group("player")

func _physics_process(_delta: float) -> void:
	var dir := Vector2(
		Input.get_axis("move_left", "move_right"),
		Input.get_axis("move_up", "move_down")
	)
	velocity = dir.normalized() * SPEED if dir != Vector2.ZERO else Vector2.ZERO
	move_and_slide()
