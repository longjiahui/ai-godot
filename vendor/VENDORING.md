# Vendor 政策 · godot-ai（直用层）

`vendor/godot-ai` 是上游 [hi-godot/godot-ai](https://github.com/hi-godot/godot-ai)（MIT，版权归其作者，本仓库保留其根目录 `LICENSE` 声明）的 **git submodule**，原样直用不重写。

- **当前锁定：tag `v4.4.2`** = 上游 commit `423954f4314e250fa2602525d461debc91b1a173`（对应 Godot 4.7+ 的 v4 系列）。submodule HEAD 即版本锁；`git submodule status` 可随时核对。
- **形式变更记录（2026-12-01）**：前代 godot-ai-engine 因 github.com git 协议不可达降级为 codeload 源码包直存；本仓库 2026-12-01 初始化时沿用直存，当日实测 git 协议恢复（`ls-remote`/clone 正常），**已按用户决策转回 submodule 首选形式**。转换时与直存副本逐项核验：文件数 1015 = 1015，tag commit 一致；直存时代的 zip SHA256 `F7A0BC66C211FE5FA16C26AFF7935D2BAFA493FF1D99103961564356D01DAD56`（19,513,564 字节）保留作为同 tag 交叉校验基准。
- **克隆本仓库后**：`git submodule update --init vendor/godot-ai` 即可复原（网络依赖 github.com HTTPS）。
- 升级规则：改 submodule 指向（新 tag）+ 回归 `apps/gateway` 契约冒烟 + 更新本文件版本记录，提交信息注明旧→新版本。不允许「顺手升级」。
- 只读使用；如必须打补丁（MIT 允许），补丁以独立文件放 `gd/patch/`（届时建立）并在提交信息显式列出，禁止直接改 submodule 内容。
- 上游工具契约以其自带 `vendor/godot-ai/docs/TOOLS.md` 为准，本仓库不复制（见 `docs/specs/DESIGN.md` 分工）；TS 侧协议提炼见 `apps/gateway/docs/protocol.md`。上游文档（TOOLS.md 及精选专题篇）由 gateway `editor_docs` 工具**原位按需读**（submodule 未初始化时 fail-fast `E_EDITOR_DOCS_MISSING`），仍不复制任何文档内容进仓库。
