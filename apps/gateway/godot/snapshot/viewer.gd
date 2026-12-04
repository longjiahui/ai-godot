extends SceneTree
## gateway 快照 viewer：独立渲染进程实例化场景/资产 → 智能取景 → viewport 抓帧 → 存 PNG → 退出。
## 由 apps/gateway/src/godot/snapshot_runner.ts 装配：
##   godot --path <proj> -s viewer.gd --borderless --position 4000,4000 \
##     -- <kind: scene|asset> <res_path> <out_png_abs> <max_resolution>
## 画布在脚本内统一收口（项目窗口设置会覆盖 CLI --resolution，实测 819x480/1600x960 漂移）。
## 出口协议：stdout 单行 SNAP_RESULT:{json}（ok/msg/w/h/out；sand3d runner 同款）。
## 退出码：0 成功；1 用法/加载失败；2 抓帧失败；3 无可渲染内容（E_SNAPSHOT_EMPTY 语义）。
## 取景语义（工具 description 同源，改动需两处同步）：
##   2D：跟随场景内启用的 Camera2D（入树自动接管视口）；无相机按可见内容
##       （Sprite2D/Polygon2D/TileMapLayer/Control）包围盒 zoom-to-fit；未覆盖的可绘制类型回落世界原点。
##   3D：跟随场景内启用的 Camera3D；无相机按 VisualInstance3D AABB 合并 → 3/4 视角相机
##       fit（radius*1.8）+ 默认平行光注入。

const CANVAS := Vector2i(1024, 640)

func _init() -> void:
	_run.call_deferred()

func _run() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() < 4:
		_emit(false, "usage: -- <kind> <res_path> <out_png> <max_resolution>", 0, 0, "")
		quit(1)
		return
	var kind: String = args[0]
	var res_path: String = args[1]
	var out_path: String = args[2]
	var max_res: int = clampi(int(args[3]), 64, 4096)

	DisplayServer.window_set_size(CANVAS)
	DisplayServer.window_set_position(Vector2i(4000, 4000))

	var loaded: Resource = load(res_path)
	if loaded == null:
		_emit(false, "load failed: " + res_path, 0, 0, out_path)
		quit(1)
		return
	var node: Node = null
	if loaded is PackedScene:
		node = (loaded as PackedScene).instantiate()
	elif loaded is Mesh:
		var mi := MeshInstance3D.new()
		mi.mesh = loaded as Mesh
		node = mi
	if node == null:
		_emit(false, "unsupported resource type: " + res_path, 0, 0, out_path)
		quit(1)
		return
	root.add_child(node)
	await process_frame
	await process_frame

	var framed := _frame(node, kind)
	if not framed:
		_emit(false, "no renderable content: " + res_path, 0, 0, out_path)
		quit(3)
		return

	await process_frame
	await create_timer(0.2).timeout
	var img := root.get_texture().get_image()
	if img == null:
		_emit(false, "viewport texture null", 0, 0, out_path)
		quit(2)
		return
	var w := img.get_width()
	var h := img.get_height()
	var long_edge := maxi(w, h)
	if long_edge > max_res:
		var factor := float(max_res) / float(long_edge)
		img.resize(maxi(int(w * factor), 1), maxi(int(h * factor), 1), Image.INTERPOLATE_LANCZOS)
	var err := img.save_png(out_path)
	_emit(err == OK, error_string(err), img.get_width(), img.get_height(), out_path)
	quit(0 if err == OK else 1)

## ---- 取景 ----

func _frame(node: Node, kind: String) -> bool:
	if kind == "asset":
		return _fit_3d(node)
	# scene：2D 视觉内容优先按 2D 语义，否则按 3D 语义
	if _visible_2d_rect(node) != null:
		var cam2d := _first_enabled(node, "Camera2D")
		if cam2d != null:
			return true
		var rect: Rect2 = _visible_2d_rect(node)
		_fit_2d(rect)
		return true
	var has_mesh := not _collect(node, "VisualInstance3D").is_empty()
	if not has_mesh:
		return false
	var cam3d := _first_enabled(node, "Camera3D")
	if cam3d != null:
		return true
	return _fit_3d(node)

func _fit_2d(content: Rect2) -> void:
	var vp := Vector2(CANVAS)
	var needed := content.size * 1.1
	var zoom: float = minf(vp.x / maxf(needed.x, 1.0), vp.y / maxf(needed.y, 1.0))
	zoom = clampf(zoom, 0.01, 64.0)
	var top_left := content.get_center() - vp * 0.5 / zoom
	root.canvas_transform = Transform2D(Vector2(zoom, 0), Vector2(0, zoom), -top_left * zoom)

func _fit_3d(node: Node) -> bool:
	var aabb := _merged_aabb(node)
	if aabb.size == Vector3.ZERO:
		return false
	var cam := Camera3D.new()
	root.add_child(cam)
	var center := aabb.get_center()
	var radius := maxf(maxf(aabb.size.x, aabb.size.y), aabb.size.z)
	var dir := Vector3(1.0, 0.8, 1.0).normalized()
	cam.look_at_from_position(center + dir * radius * 1.8, center, Vector3.UP)
	cam.far = radius * 10.0
	cam.current = true
	if _collect(node, "Light3D").is_empty():
		var sun := DirectionalLight3D.new()
		root.add_child(sun)
		sun.rotation = Vector3(-0.785, 0.524, 0)
		sun.light_energy = 1.2
	return true

func _merged_aabb(node: Node) -> AABB:
	var result := AABB()
	var first := true
	var stack: Array[Node] = [node]
	while not stack.is_empty():
		var cur: Node = stack.pop_back()
		if cur is VisualInstance3D:
			var vi := cur as VisualInstance3D
			var a: AABB = vi.global_transform * vi.get_aabb()
			if first:
				result = a
				first = false
			else:
				result = result.merge(a)
		for c in cur.get_children():
			stack.append(c)
	return result

## 可见 2D 内容包围盒（canvas 坐标）：覆盖 Sprite2D / Polygon2D / TileMapLayer / Control；
## 其余可绘制类型不计入（回落行为见头注释）；全部不可见或无条目 → null。
func _visible_2d_rect(node: Node) -> Variant:
	var merged := Rect2()
	var has := false
	var stack: Array[Node] = [node]
	while not stack.is_empty():
		var cur: Node = stack.pop_back()
		if cur is CanvasItem and cur.visible:
			# 显式 Variant 注解：:= 从 Variant 推断会被严格 EditorSettings 当错误（viewer.gd:152 实测）
			var r: Variant = _item_rect(cur)
			if r != null:
				var rect: Rect2 = r
				if has:
					merged = merged.merge(rect)
				else:
					merged = rect
					has = true
		for c in cur.get_children():
			stack.append(c)
	if not has:
		return null
	return merged

func _item_rect(cur: Node) -> Variant:
	if cur is Sprite2D:
		var sp := cur as Sprite2D
		return sp.get_global_transform() * sp.get_rect()
	if cur is Polygon2D:
		var pg := cur as Polygon2D
		var pts := pg.polygon
		if pts.size() == 0:
			return null
		var lo: Vector2 = pts[0]
		var hi: Vector2 = pts[0]
		for i in range(1, pts.size()):
			lo = lo.min(pts[i])
			hi = hi.max(pts[i])
		return pg.get_global_transform() * Rect2(lo, hi - lo)
	if cur is TileMapLayer:
		var tm := cur as TileMapLayer
		var used := tm.get_used_rect()
		if used.size == Vector2i.ZERO:
			return null
		var tile := Vector2(16, 16)
		if tm.tile_set != null:
			tile = tm.tile_set.tile_size
		var world := Rect2(Vector2(used.position) * tile, Vector2(used.size) * tile)
		return tm.get_global_transform() * world
	if cur is Control:
		return (cur as Control).get_global_rect()
	return null

## ---- 通用 ----

func _collect(node: Node, klass: String) -> Array:
	var found: Array = []
	var stack: Array[Node] = [node]
	while not stack.is_empty():
		var cur: Node = stack.pop_back()
		if cur.is_class(klass):
			found.append(cur)
		for c in cur.get_children():
			stack.append(c)
	return found

func _first_enabled(node: Node, klass: String) -> Node:
	for c in _collect(node, klass):
		var enabled: bool = c.get("enabled")
		if enabled:
			return c
	return null

func _emit(ok: bool, msg: String, w: int, h: int, out: String) -> void:
	print("SNAP_RESULT:" + JSON.stringify({"ok": ok, "msg": msg, "w": w, "h": h, "out": out}))
