# AnfoGame

> 用对话生成和改造 Godot 游戏——右侧直接玩，改动即时可见。

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Platform: Windows](https://img.shields.io/badge/platform-Windows-0078D6.svg)]()
[![Godot 4.7.2](https://img.shields.io/badge/Godot-4.7.2-478cbf?logo=godotengine&logoColor=white)]()

<p align="center">
  <img src="./launcher.png" width="230" alt="项目启动器：多项目列表、静默启动与 MCP 鉴权开关" />
  &nbsp;&nbsp;
  <img src="./workspace.png" width="690" alt="工作区：agent 对话、工具调用与实机预览" />
</p>

<p align="center">
  <sub><b>项目启动器</b> · 多项目 / 静默启动 / MCP 鉴权&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;<b>工作区</b> · 多会话 agent / 工具调用 / 实机预览</sub>
</p>

---

## 它是什么

AnfoGame 是一个面向 Godot 的 AI 游戏工作台。你在左侧和 agent 对话，让它在真实项目里改脚本、搭场景、接输入、跑测试；右侧直接启动游戏，用键盘鼠标试玩。

预览不是视频流，而是把真实的 Godot 游戏窗口收编进工作区——画面、操作、手感都和直接运行游戏一样。

你可以只在壳内和 agent 聊，也可以把同一个项目交给 Claude Code、Codex 等外部 agent 接管。

## 能做什么

| 功能 | 说明 |
|---|---|
| **对话生成** | agent 直接编辑项目里的 GDScript、场景、输入映射和项目设置 |
| **实机试玩** | 真实 Godot 窗口收编进工作区，键鼠原生直达，不是画面串流 |
| **场景预览** | 在右侧选择任意场景直接运行，改完马上看效果 |
| **自动测试** | 让 agent 跑项目测试，用测试结果驱动下一轮修改 |
| **多会话并行** | 同一个项目可以开多个会话；切走不会打断正在运行的 agent |
| **图片反馈** | 截图、设计稿可以直接拖进对话，让 agent 看着改 |
| **3D 资产** | 用程序生成 GLB / OBJ / STL 模型，并即时预览（可选功能） |
| **多项目管理** | 启动器管理多个项目，可静默后台运行，随时打开窗口 |
| **外部 agent** | Claude Code、Codex 等 MCP 客户端可接入同一个项目 |

## 安装与启动

当前版本通过源码启动，不需要额外编译。首次使用请按顺序完成下面几步。

### 1. 准备环境

- **Windows 10 / 11（64 位）**
- **Git**
- **Node.js 22 LTS 或更高版本**
- **pnpm 10**
- **Bun 1.4 或更高版本**

安装 pnpm 与 Bun：

```bash
npm install -g pnpm@10
npm install -g bun
```

> Godot 4.7.2 由初始化脚本自动下载，无需手动安装。

### 2. 一键初始化

克隆并进入仓库后执行：

```bash
git clone https://github.com/longjiahui/ai-godot.git
cd ai-godot
pnpm bootstrap
```

`pnpm bootstrap` 会依次完成：

- 初始化内置的 Godot AI 插件（git submodule）；
- 安装项目依赖；
- 补齐 Electron 二进制（约 250 MB，已存在则跳过）——electron 45 起不再随依赖自动下载；
- 下载 Godot 4.7.2 标准版到 `tools\godot\`（约 82 MB，SHA-256 校验，已存在则跳过）。

脚本可以重复执行，不会重复下载。

<details>
<summary>自动初始化失败？手动执行</summary>

```bash
git submodule update --init vendor/godot-ai
pnpm install
```

然后从 [Godot 4.7.2-stable 发布页](https://github.com/godotengine/godot/releases/tag/4.7.2-stable) 下载 Windows 标准版（`Godot_v4.7.2-stable_win64.exe.zip`），解压后把下面两个文件放到 `tools\godot\`（目录不存在就新建）：

```
tools\godot\Godot_v4.7.2-stable_win64.exe
tools\godot\Godot_v4.7.2-stable_win64_console.exe
```

</details>

### 3. 启动

在仓库根目录执行：

```bash
pnpm dev
```

启动器窗口出现即表示启动成功。这是程序主窗口——关闭它会退出 AnfoGame。

之后每次启动，只需在仓库根目录执行 `pnpm dev`。

### 4. 首次配置

1. 在启动器点 **「新建项目」**，选择 `minimal-2d` 模板（或登记一个已有的 Godot 项目目录）；
2. 首次创建会执行资源导入和启动冒烟，需要稍等一会儿；
3. 项目创建完成后，点行内 **「启动」** 打开工作区；
4. 在工作区左下角打开 **「设置 → 连接」**，新建模型连接：选择厂商、填写 API Key、选择模型并保存；
5. 回到对话，开始让 agent 改游戏。

API Key 只保存在本机，经系统加密后存放在 `~/.anfogame/connectors.json`。

## 使用

### 项目启动器

- **新建项目**：从 `minimal-2d` 模板创建，或创建一个空项目，或登记已有 Godot 项目目录；
- **启动**：打开项目工作区；
- **静默启动**：只启动后台服务，不打开窗口；之后可随时「打开窗口」；
- **停止**：停止该项目的全部后台进程；
- **MCP 鉴权**：控制外部 agent 连接时是否需要凭证，下次启动后生效。

### 工作区

- **对话**：多会话并行；支持思考过程、工具调用卡片和图片附件；
- **预览**：右侧选择「整项目」或某个场景，点 Play 直接运行；Stop 结束；
- **设置**：管理模型连接、MCP 服务器和技能，修改后下一轮对话即生效。

### 外部 agent 接入

项目启动后，启动器行内会显示该项目的 MCP 地址。把地址填入 Claude Code、Codex 等 MCP 客户端即可接入。

默认不要求鉴权；需要时打开项目行内的「MCP 鉴权」开关，下次启动后生效。

## 可选：3D 资产

如果需要让 agent 生成 3D 模型，先安装 [uv](https://docs.astral.sh/uv/getting-started/installation/)，然后执行一次环境准备：

```bash
pnpm sand3d:setup
```

首次会下载约 300 MB 的运行时，之后幂等。准备完成后，直接在对话里让 agent 做 3D 资产即可。

## 常见问题

**提示找不到 Godot**

先运行 `pnpm bootstrap`，脚本会自动下载。仍找不到时，确认两个可执行文件位于 `tools\godot\` 且版本为 4.7.2；也可以设置 `ANFOGAME_GODOT_EXE` 指向 `Godot_v4.7.2-stable_win64.exe` 的完整路径（设置后 bootstrap 会直接使用该路径并跳过下载）。

**pnpm bootstrap 下载失败或很慢**

检查网络后重新执行 `pnpm bootstrap`（可以重复运行）；也可以按上方「自动初始化失败？手动执行」自行放置 Godot。

**提示找不到 Bun**

安装 Bun 1.4+，或设置 `ANFOGAME_BUN` 指向 `bun.exe` 的完整路径。

**MCP 鉴权开关没有立即生效**

鉴权模式在项目下次启动时应用；改完开关后重启项目。

**支持 macOS / Linux 吗**

暂不支持。工作区预览依赖 Windows 原生窗口收编，当前仅提供 Windows 版本。

**项目数据存在哪里**

项目自身的配置在项目目录下的 `.anfogame\`；模型连接、MCP 与技能等全局配置在 `~/.anfogame/`。

## 反馈

遇到问题或有建议，欢迎在 [GitHub Issues](https://github.com/longjiahui/ai-godot/issues) 反馈。

## License

[MIT](LICENSE)
