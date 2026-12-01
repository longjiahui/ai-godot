extends Node2D
## Minimal 2D · 移动方块吃金币的最小可玩模板。
## 玩法：方向键 / WASD 移动，收集全部金币后显示 You Win。
## 金币位置固定（确定性），供 tests/test_suite.gd 无头验证。

const COIN_SCENE: PackedScene = preload("res://scenes/coin.tscn")
const COIN_POSITIONS: Array[Vector2] = [Vector2(320.0, 120.0), Vector2(480.0, 240.0), Vector2(560.0, 80.0)]

var score: int = 0
var won: bool = false

@onready var coins: Node2D = $Coins
@onready var label: Label = $HUD/Label

func _ready() -> void:
	for pos in COIN_POSITIONS:
		var coin: Area2D = COIN_SCENE.instantiate()
		coin.position = pos
		coin.body_entered.connect(_on_coin_body_entered.bind(coin))
		coins.add_child(coin)

func _process(_delta: float) -> void:
	if won:
		label.text = "You Win! Score: %d" % score
	else:
		label.text = "Score: %d" % score

func _on_coin_body_entered(body: Node2D, coin: Area2D) -> void:
	if won or not body.is_in_group("player"):
		return
	score += 1
	coin.queue_free()
	if score >= COIN_POSITIONS.size():
		won = true
