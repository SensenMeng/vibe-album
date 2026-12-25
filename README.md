# Vibe Album

An in-chat image gallery for Codex and Antigravity. Browse conversation images and jump back to their source messages.

在输入栏点一下「对话相册」，就能浏览当前对话里的上传图、AI 生成图、工具输出和回复中的图片引用。打开预览可放大、复制、保存，或点「跳到对话原处」定位产生图片的消息。图库按日期分组，支持筛选来源与合并重复引用。

## 实机预览

截图在 Codex 和 Antigravity 的实际窗口中渲染，使用为文档制作的示例对话和风景明信片。

<table>
  <thead>
    <tr><th>客户端</th><th>浅色</th><th>深色</th></tr>
  </thead>
  <tbody>
    <tr>
      <th>Codex</th>
      <td><img src="docs/screenshots/codex-light.png" alt="Codex 浅色相册中的四张示例明信片" width="400"></td>
      <td><img src="docs/screenshots/codex-dark.png" alt="Codex 深色相册中的四张示例明信片" width="400"></td>
    </tr>
    <tr>
      <th>Antigravity</th>
      <td><img src="docs/screenshots/antigravity-light.png" alt="Antigravity 浅色相册中的四张示例明信片" width="400"></td>
      <td><img src="docs/screenshots/antigravity-dark.png" alt="Antigravity 深色相册中的四张示例明信片" width="400"></td>
    </tr>
  </tbody>
</table>

窄窗优先显示原图，「跳到对话原处」在预览顶栏，文件信息和查找入口可以从「详情」展开。[Codex 浅色预览](docs/screenshots/codex-preview-light.png) · [Antigravity 深色预览](docs/screenshots/antigravity-preview-dark.png)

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

相册只读取本机可访问的宿主记录。尚未同步到本机的记录无法列出，远程引用请回到原对话查看。图片和会话信息经本机回环接口传给相册，缩略图缓存在运行进程中。[实现与数据边界](docs/architecture.md)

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
