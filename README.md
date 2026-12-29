# Vibe Album

An in-chat image gallery for Codex and Antigravity. Browse conversation images and jump back to their source messages.

**从一张图，找回当时的提示词。** 打开「对话相册」，点开想找的图，再点「跳到对话原处」，就能回到图片所在的那轮对话。

[快速开始](#快速开始) · [架构图](#架构图) · [目录结构](#目录结构) · [实现与数据边界](docs/architecture.md)

## 相册预览

**找图**　拖动顶部滑杆调节玻璃通透度，用图片来源旁的滑杆调整缩略图大小。相册按日期排列。只想看模型画的版本，点「AI 生成」。同一张图在回复里出现了好几次，打开「合并重复引用」就能少翻几屏。

![Codex 浅色模式下的对话相册，展示八张示例明信片](docs/screenshots/codex-light.png)

**看图和回溯**　点开缩略图可以查看实际大小、复制或保存。要找当时的修改要求，点预览左上方的「跳到对话原处」。Antigravity 合并显示多个步骤时，会跳到包含图片的轮次。

| Codex 示例 · 宽窗浅色预览 | Antigravity 示例 · 窄窗深色预览 |
| --- | --- |
| ![Codex 预览顶栏的跳转、复制和保存按钮](docs/screenshots/codex-preview-light.png) | ![Antigravity 窄窗预览与详情入口](docs/screenshots/antigravity-preview-dark.png) |

*截图由浏览器加载正式图库页面生成，使用虚构对话和风景明信片。客户端背景、原生窗口材质和跳转入口会随运行环境变化。*

<details>
<summary>展开对比浅色和深色图库</summary>

<table>
  <thead>
    <tr><th>示例</th><th>浅色</th><th>深色</th></tr>
  </thead>
  <tbody>
    <tr>
      <th>Codex</th>
      <td><img src="docs/screenshots/codex-light.png" alt="Codex 浅色相册中的示例明信片" width="400"></td>
      <td><img src="docs/screenshots/codex-dark.png" alt="Codex 深色相册中的示例明信片" width="400"></td>
    </tr>
    <tr>
      <th>Antigravity</th>
      <td><img src="docs/screenshots/antigravity-light.png" alt="Antigravity 浅色相册中的示例明信片" width="400"></td>
      <td><img src="docs/screenshots/antigravity-dark.png" alt="Antigravity 深色相册中的示例明信片" width="400"></td>
    </tr>
  </tbody>
</table>

</details>

<details>
<summary>查看从图片跳回对话的 12 秒操作示意</summary>

![操作示意：在四张山景中选中橙紫色日落，预览后跳回描述远山配色的消息](docs/demo.svg)

</details>

## 快速开始

需要 macOS 13 或更高版本，以及 Node.js 22.13 或更高版本。先克隆仓库。

```sh
git clone https://github.com/SensenMeng/vibe-album.git
cd vibe-album
```

### Codex

在仓库目录注册本地市场并安装插件。

```sh
codex plugin marketplace add "$PWD"
codex plugin add vibe-album@vibe-album-local
```

在 Codex Desktop 中刷新插件，从对话右侧面板的标签页菜单打开「对话相册」，也可以在对话里说「打开相册」。首次启用「跟随活动」时，按 Codex 的提示审核插件的会话 hook。

要使用输入栏按钮，先用 `⌘Q` 退出 Codex，再运行以下命令，或双击仓库里的「启动 Codex 相册.command」。进入已有本机对话后，相册按钮在输入栏左下方的权限控件旁。

```sh
npm run codex:composer
```

仓库也包含用户级 [Dock 自动加载验证版](native/codex-autostart/main.swift) 的源码。它在原应用冷启动就绪后请求一次正常重开，再挂载相册。输入栏挂载和消息定位使用 Codex Desktop 的界面结构和本机回环调试端口，客户端更新后需重新验证兼容性。调试端口在 Codex 运行期间可被本机其他进程访问。

### Antigravity

安装 Antigravity CLI 后，在仓库目录运行以下命令。

```sh
agy plugin validate "$PWD"
agy plugin install "$PWD"
```

从对话侧栏的 **+ → Plugins → 对话相册** 打开，或从左侧 **Plugins** 打开独立的标签页。在 macOS 上，输入栏按钮复用 Castor 已开启的本机调试连接。已具备该连接时，模型选择器旁会出现「对话相册」。[Codex Castor](https://github.com/JAY201368/codex-castor)

预览中的跳转会按宿主步骤编号加载历史内容。Antigravity 合并显示步骤时，相册会定位到包含图片的轮次。

### 独立窗口

可以直接在浏览器打开本机相册并选择对话。

```sh
npm start -- --browser
```

要启动 macOS 原生独立窗口，先用 Xcode Command Line Tools 构建，再运行相册。

```sh
sh native/build.sh
npm start
```

宽窗口会将对话列表展开为侧栏。顶部滑杆调节玻璃通透度，图片来源旁的滑杆调节缩略图大小。两项设置仅在当前页面有效。开启系统「降低透明度」时，相册使用实色背景。

用 macOS 26 或更新的 SDK 和 Swift 6.2 及以上版本构建后，macOS 26 及以上的独立窗口会使用原生玻璃，旧系统使用磨砂材质。透明网页依赖 WebKit 的非公开背景开关。如果系统未提供这个开关，窗口会保留网页背景。

相册只读取本机可访问的宿主记录。尚未同步到本机的记录无法列出，远程引用请回到原对话查看。图片和会话信息经本机回环接口传给相册，缩略图缓存在运行进程中。[实现与数据边界](docs/architecture.md)

## 架构图

以输入栏打开相册为例，加载图库时，界面通过宿主提供的请求接口获取图片列表，再按需读取缩略图。点击「跳到对话原处」时，界面把图片的来源位置交给宿主，宿主负责加载并定位那条消息。

```mermaid
flowchart TB
  C["Codex 输入栏 · Shadow DOM"] --> G
  A["Antigravity 输入栏 · iframe"] --> G
  M["MCP Apps · 私有工具"] --> G
  W["浏览器 / macOS 窗口 · 本机回环"] --> G
  G["共享相册界面 · mountGallery"] -->|请求列表或图片| H["host.mjs · dispatch"]
  H --> B["Album · 会话与图片令牌"]
  B --> R["读取器注册表"]
  R --> D["Codex / Antigravity / DSH 本机记录"]
  B --> I["media.mjs · 原图与缩略图"]
  B --> S["swpf.mjs · 可选归档查询"]
  G -.->|跳到对话原处| N["宿主导航 · 按图片来源定位消息"]
```

## 目录结构

下面列出主要入口和实现文件。修改图库布局从 [gallery.html](src/gallery.html) 开始，接入新客户端可对照 [DSH 示例](dsh-plugin/) 和 [适配器接口](docs/architecture.md#接入客户端)。

```text
vibe-album/
├── .agents/plugins/             Codex 本地市场
├── .codex-plugin/、.mcp.json    Codex 插件与 MCP 配置
├── plugin.json、mcp_config.json Antigravity 插件与 MCP 配置
├── hooks/、hooks.json           跟随最近活动的对话
├── skills/album/                对话中打开相册的技能
├── sidecars/composer/           Antigravity 输入栏入口
├── src/
│   ├── gallery.html、gallery.css、gallery.js   共享图库与预览
│   ├── codex-composer.mjs、antigravity-composer.mjs  输入栏挂载
│   ├── desktop.mjs、mcp.mjs     独立窗口与 MCP 服务
│   ├── transports/              页面与宿主之间的通信
│   ├── host.mjs、album.mjs      操作分派、会话与图片访问
│   ├── runtime.mjs、adapters/   注册并接入各客户端
│   ├── readers.mjs、image-entries.mjs  读取记录、提取图片
│   └── media.mjs、swpf.mjs、macos.mjs  图像处理、归档与系统操作
├── native/                      macOS 窗口、自启动与共享运行时安装
├── dsh-plugin/                  DSH Web 接入示例
├── tests/album.test.mjs         自动化测试
└── docs/                        架构说明、演示与实机截图
```

## 可选集成

### 实验归档反向索引

如果已有 SWPF 实验索引，可在仓库根目录创建 `config.local.json`，把下面的示例路径换成自己的路径。该文件已列入 `.gitignore`。

```json
{
  "swpf": {
    "script": "/path/to/swpf_index.py",
    "roots": ["/path/to/runs"]
  }
}
```

在图片预览的「详情」里选「在 SWPF 实验归档中查找」。相册用原图的 SHA-256 查询已有索引，读取匹配的归档条目和来源信息。重命名的副本可以匹配，裁剪或重新编码后的文件需要按实际存档的字节查找。

### 共享运行时与第三客户端

已有 Codex 自启动组件、Codex MCP 插件和 Antigravity 插件时，可用 [共享运行时安装器](native/install-shared-runtime.py) 将三个入口指向同一份版本目录。运行 `python3 native/install-shared-runtime.py --help` 查看参数。

[DSH Web 示例插件](dsh-plugin/) 展示如何接入共享相册。将这个目录链接到测试配置的 `DSH_HOME/node_modules/vibe-album-dsh`，再用下面的补丁启动 `dsh --profile web --patch /path/to/album.patch.yml`。

```yaml
- insert:
    - id: vibe-album-dsh
      name: vibe-album-dsh
```

该插件默认使用共享运行时。也可以在启动前把 `VIBE_ALBUM_RUNTIME` 设为相册仓库的绝对路径。读取 DSH 的压缩会话日志需要 Node.js 的 Zstandard 支持。

## 测试

```sh
npm test
```

测试覆盖图片读取、刷新、会话隔离、MCP Apps、本地回环接口和第三客户端接入。回环测试需要能够绑定本机临时端口。
