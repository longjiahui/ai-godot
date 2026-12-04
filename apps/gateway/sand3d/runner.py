# sand3d runner —— gateway 有界子进程执行的 Python 侧入口。
#
# 契约（SSOT 镜像 = gateway 工具 description + docs/specs/sand3d.md）：
#   输入程序：一个 Python 文件，必须定义顶层 `def build():` 并返回 s3d 根对象
#   （assembly / group / 部件）；程序内自行 `import sand3d as s3d`。
#   runner 职责：exec 程序 → 调 build() → 按白名单格式导出到 --dir/<name>.<fmt>
#   → 可选渲染预览 PNG（程序无相机/灯光时注入默认，程序可自带覆盖灯光）。
#   结果以单行 JSON（前缀 `SAND3D_RESULT:`）写在 stdout 末尾；程序自身的
#   print/bpy 输出照常进 stdout/stderr，由 gateway 侧 TailBuffer 收敛。
#   导出格式白名单 glb/obj/stl 在此二次校验（gateway schema 之外防线纵深）。
#
# 渲染：优先 Cycles + CPU 低采样（headless 无 GPU 依赖、确定性）；渲染异常
# 降级 Workbench（studio 光照，无灯光依赖）。分辨率固定 512×512。

import argparse
import json
import math
import os
import sys
import traceback

RESULT_MARKER = "SAND3D_RESULT:"
ALLOWED_FORMATS = ("glb", "obj", "stl")


def emit(payload: dict) -> None:
    """唯一结果出口：单行 JSON 进 stdout 末尾，随后立即退出。"""
    sys.stdout.write(RESULT_MARKER + json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def fail(message: str, traceback_tail: str = "") -> None:
    emit({"ok": False, "error": message, "tracebackTail": traceback_tail[-4000:]})
    sys.exit(1)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="sand3d runner")
    parser.add_argument("--program", required=True, help="程序文件路径（须定义 def build()）")
    parser.add_argument("--name", required=True, help="导出基名（assembly 名与文件名）")
    parser.add_argument("--dir", required=True, help="导出目录（gateway 已按项目监禁解析）")
    parser.add_argument("--formats", default="glb", help="逗号分隔导出格式，白名单 glb/obj/stl")
    parser.add_argument("--render", choices=["on", "off"], default="on", help="是否渲染预览 PNG")
    parser.add_argument("--preview", help="预览 PNG 输出路径（render=on 时必填）")
    args = parser.parse_args()
    formats = [f.strip().lower() for f in args.formats.split(",") if f.strip()]
    bad = [f for f in formats if f not in ALLOWED_FORMATS]
    if bad:
        fail(f"不支持的导出格式：{bad}（白名单 {list(ALLOWED_FORMATS)}）")
    if not formats:
        fail("formats 为空")
    args.formats = formats
    if args.render == "on" and not args.preview:
        fail("render=on 需要 --preview")
    args.render = args.render == "on"
    return args


def run_program(program_path: str, name: str):
    """exec 用户程序并调 build()，返回 s3d 根对象。"""
    import bpy

    # 残留清理：bpy 默认启动场景自带 Camera/Cube/Light（1000W 点光），不清除会
    # 糊爆渲染并干扰导出场景；程序运行期创建的对象（含 s3d 灯光/相机）不在快照
    # 内，不受影响（P0 实测教训）。
    pre_names = [o.name for o in bpy.context.scene.objects]
    # utf-8-sig：容错 BOM（LLM 产物与 Windows 工具链常带 U+FEFF，无语义，剥掉）
    with open(program_path, "r", encoding="utf-8-sig") as f:
        source = f.read()
    namespace = {"__name__": "__sand3d_program__", "__file__": program_path}
    try:
        exec(compile(source, program_path, "exec"), namespace)  # noqa: S102 —— 信任模型见 docs/specs/sand3d.md
    except Exception:
        fail(f"程序执行抛错：{sys.exc_info()[0].__name__}: {sys.exc_info()[1]}", traceback.format_exc())
    build = namespace.get("build")
    if not callable(build):
        fail("程序未定义顶层 `def build():`（runner 契约：build() 返回 s3d 根对象）")
    try:
        root = build()
    except Exception:
        fail(f"build() 抛错：{sys.exc_info()[0].__name__}: {sys.exc_info()[1]}", traceback.format_exc())
    if root is None:
        fail("build() 返回 None（须返回 s3d 根对象：assembly/group/部件）")
    for stale in pre_names:
        obj = bpy.data.objects.get(stale)
        if obj is not None:
            bpy.data.objects.remove(obj)
    return root


def export_all(root, out_dir: str, name: str, formats: list[str]) -> list[dict]:
    import sand3d as s3d

    os.makedirs(out_dir, exist_ok=True)
    exports = []
    for fmt in formats:
        out_path = os.path.join(out_dir, f"{name}.{fmt}")
        try:
            s3d.export(root, out_path)
        except Exception:
            fail(f"导出 {fmt} 失败：{sys.exc_info()[0].__name__}: {sys.exc_info()[1]}", traceback.format_exc())
        size = os.path.getsize(out_path) if os.path.isfile(out_path) else 0
        if size == 0:
            fail(f"导出 {fmt} 产物缺失或为空：{out_path}")
        exports.append({"format": fmt, "path": out_path, "bytes": size})
    return exports


def render_preview(png_path: str) -> dict:
    """渲染预览：Cycles CPU 优先，异常降级 Workbench。返回 {path, renderer}。"""
    import bpy
    from mathutils import Vector

    scene = bpy.context.scene
    meshes = [o for o in scene.objects if o.type == "MESH"]
    if not meshes:
        fail("场景无 mesh 对象，无法渲染预览")

    # 世界包围盒（world 空间，8 角点变换）
    lo = Vector((math.inf,) * 3)
    hi = Vector((-math.inf,) * 3)
    for obj in meshes:
        for corner in obj.bound_box:
            world = obj.matrix_world @ Vector(corner)
            lo = Vector(map(min, lo, world))
            hi = Vector(map(max, hi, world))
    center = (lo + hi) / 2
    radius = max((hi - lo).length / 2, 1e-3)

    # 相机：3/4 视角看向包围盒中心
    cam_data = bpy.data.cameras.new("Sand3dPreviewCam")
    cam_obj = bpy.data.objects.new("Sand3dPreviewCam", cam_data)
    scene.collection.objects.link(cam_obj)
    direction = Vector((1.0, -1.0, 0.75)).normalized()
    cam_obj.location = center + direction * radius * 2.8
    cam_obj.rotation_euler = (center - cam_obj.location).to_track_quat("-Z", "Y").to_euler()
    cam_data.lens = 50
    # 裁剪面随包围盒半径自适应：Blender 相机默认 clip_end（~1000 场景单位）对
    # 毫米制真实尺度模型太近，整机被裁到远裁剪面之外，预览只剩世界底色纯灰
    # （programmer_desk 全灰即此因；相机距 = radius*2.8，取 radius*10 留足余量）
    cam_data.clip_start = max(radius * 0.01, 0.05)
    cam_data.clip_end = max(radius * 10.0, 1000.0)
    scene.camera = cam_obj

    # 程序未布光时注入默认灯光（能量随尺度缩放；预览需要可读轮廓与阴影）
    if not any(o.type == "LIGHT" for o in scene.objects):
        key = bpy.data.lights.new("Sand3dKey", type="SUN")
        key.energy = 1.2
        key.angle = math.radians(15)
        key_obj = bpy.data.objects.new("Sand3dKey", key)
        key_obj.rotation_euler = (math.radians(50), 0, math.radians(30))
        scene.collection.objects.link(key_obj)
        fill = bpy.data.lights.new("Sand3dFill", type="AREA")
        fill.energy = radius * radius * 1.2
        fill.size = radius * 3
        fill_obj = bpy.data.objects.new("Sand3dFill", fill)
        fill_obj.location = center + Vector((-1.0, 1.0, 0.5)).normalized() * radius * 3
        fill_obj.rotation_euler = (center - fill_obj.location).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(fill_obj)

    # 世界底色中性灰（压暗衬轮廓，不透明便于查看）
    world = bpy.data.worlds.get("World") or bpy.data.worlds.new("World")
    if not world.use_nodes:
        world.use_nodes = True  # bpy 5.2 默认已开；仅缺失时设置（6.0 起该属性将移除）
    bg = world.node_tree.nodes.get("Background")
    if bg is not None:
        bg.inputs[0].default_value = (0.12, 0.12, 0.12, 1.0)
        bg.inputs[1].default_value = 1.0
    scene.world = world

    scene.render.resolution_x = 512
    scene.render.resolution_y = 512
    # bpy 5.x 默认 AgX 会把中性灰胶片化提亮，预览发灰；Standard 线性直出对比清晰，利于 agent 自检
    scene.view_settings.view_transform = "Standard"
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = png_path
    os.makedirs(os.path.dirname(png_path) or ".", exist_ok=True)

    renderer = "cycles"
    try:
        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = 32
        bpy.ops.render.render(write_still=True)
    except Exception:
        renderer = "workbench"
        scene.render.engine = "BLENDER_WORKBENCH"
        bpy.ops.render.render(write_still=True)

    if not os.path.isfile(png_path) or os.path.getsize(png_path) == 0:
        fail(f"渲染产物缺失或为空：{png_path}")
    return {"path": png_path, "renderer": renderer}


def main() -> None:
    args = parse_args()
    if not os.path.isfile(args.program):
        fail(f"程序文件不存在：{args.program}")
    root = run_program(args.program, args.name)
    exports = export_all(root, args.dir, args.name, args.formats)
    preview = render_preview(args.preview) if args.render else None
    emit({"ok": True, "name": args.name, "exports": exports, "preview": preview})


if __name__ == "__main__":
    main()
