# 实现与数据边界

Codex、Antigravity、独立窗口和 MCP Apps 使用同一套相册页面和后端服务。

```text
挂载与传输 → mountGallery（HTML、CSS、JS）
     │
     └──→ 操作分派 → Album → 读取器注册表
                         ├→ 图片与缩略图
                         └→ SWPF 查询
```

| 位置 | 职责 | 验证 |
|---|---|---|
| `src/gallery.*`、`src/host.mjs` | 相册界面、静态资源装配、后端操作分派 | 侧栏 UI 资源、独立窗口与输入栏脚本 |
| `src/album.mjs` | 会话列表、会话级图片令牌、实验产物关联 | 归档读取、跨会话令牌隔离、缩略图刷新 |
| `src/readers.mjs`、`src/image-entries.mjs` | 读取器注册表、JSONL 增量读取、图片引用解析 | 四类图片、文件追加、调用输出备份 |
| `src/runtime.mjs`、`src/adapters/` | 组装读取器。适配器处理会话标识、原始记录、来源位置和客户端元数据 | 内置读取器及第三适配器接入 |
| `src/desktop.mjs`、`src/mcp.mjs`、`src/transports/` | 私有回环、MCP Apps 和内嵌窗口的传输 | 回环请求、嵌入源限制、MCP 私有工具 |
| `src/codex-composer*.mjs`、`src/antigravity-composer.mjs`、`src/composer-widget.mjs` | 输入栏挂载、传输接入与原消息导航 | 绑定当前会话、定位尚未挂载的原消息 |
| `src/media.mjs`、`src/swpf.mjs`、`src/macos.mjs` | 原图与缩略图、现有实验索引、访达和对话链接 | 渲染、原图字节校验、索引命中 |

## 会话和图片条目

宿主记录是图片出处。Codex 与 Antigravity 复用 JSONL 增量读取器，最近五条读取结果和文件偏移保存在进程内。跟随活动 hook 只持久化各客户端最近的会话标识和活动时间。缩略图使用进程内缓存，SWPF 继续使用已有归档和缓存。

读取器提供 `session(id)`、`list()` 和 `read(id)`。会话元数据使用 `{id, title, updated}`。一条图片使用 `{key, source, sourceId, time, label, ref, location}`。`source` 对应上传、AI 生成、工具和引用四类。`ref` 可使用本机路径、内嵌图片或远程引用。`location` 是可选的 JSON 数据，由宿主导航解释。相册根据文件引用或内嵌字节合并重复引用，默认保留图片的每次出现。实验追溯读取当前原图字节。同路径原图被替换后，刷新会重新核对已加载的缩略图。

## 接入客户端

入口通过 `loadRegistry()` 加载客户端。可将 `VIBE_ALBUM_ADAPTERS` 指向本地模块的绝对路径，该模块默认导出一个适配器或一个适配器数组。适配器声明 `id`、`label`、`normalizeId(value)` 和 `reader`。标识归一化函数返回规范字符串或 `null`。可选的 `activityId` 解析 hook，`mcp` 提供入口元数据和初始会话，`openConversation` 打开宿主对话，`embedDocument` 为回环窗口接入客户端的内嵌导航。

挂载入口调用 `mountGallery({root, options, request, navigation, watchSelection})`，关闭时调用返回的清理函数。`request(action, args)` 在每种传输上提供相同操作，图片统一返回 `{blob, stamp}`。`navigation(selection, row, title)` 从宿主返回相应的按钮标签和执行函数。现有 Codex 用隔离的 CDP 接口在 Shadow DOM 中运行相册。Antigravity 用本机回环页面在 iframe 中运行相册，通过已绑定的父窗口定位对话步骤。两种挂载都以当前本机会话为入口。

MCP 的打开相册工具返回选择信息。界面通过 app 私有工具请求相册数据。独立窗口使用每个进程单独生成的访问路径和回环地址。内嵌回环页面校验父窗口的本机来源。Codex 在隔离执行环境中注册数据接口，核对当前对话后提供图片。

DSH 是第三个接入示例。`src/adapters/dsh.mjs` 读取本地会话日志和附件。`dsh-plugin/client.js` 向 `conversation.input.left` 插槽注册按钮。`dsh-plugin/host.mjs` 在 DSH 的认证路由中装配相册，按当前会话调用同一个 `Album` 实例。DSH 入口目前提供相册和图片来源信息。
