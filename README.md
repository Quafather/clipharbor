# ClipHarbor · 视频下载助手

Chrome / Edge 扩展和可独立部署的 yt-dlp 服务。浏览器只在你点「解析」后提交链接。后端既可以在自己的服务器上运行，也可以直接在本机运行，前端无需重新构建。

| 目录 | 负责什么 | 使用入口 |
| --- | --- | --- |
| [frontend/](frontend/) **前端** | Manifest V3 扩展、当前标签页、清晰度、进度、浏览器保存和失败回退 | [安装和配置](frontend/README.md) |
| [backend/](backend/) **后端** | FastAPI、yt-dlp、FFmpeg、临时文件和下载票据 | [本地运行、Docker 和 API](backend/README.md) |
| [deploy/](deploy/) **服务器部署** | systemd 服务、HTTPS、证书续期 | [服务器部署](deploy/README.md) |
| [tests/](tests/) | Python 测试和隔离浏览器测试 | 下方测试命令 |

## 最快上手

1. 已有服务和私人连接文件时，直接去第 2 步。要使用本机后端，请安装 Python 3.12、FFmpeg、FFprobe，在仓库根目录运行以下命令。

   ```powershell
   python -m venv .venv
   .\.venv\Scripts\python -m pip install -r backend/requirements.txt
   .\.venv\Scripts\python -m backend.local
   ```

2. 在 `edge://extensions` 或 `chrome://extensions` 开启开发人员模式，选择「加载解压缩的扩展」，选中 **frontend 文件夹**。无需 npm 构建。
3. 打开扩展 → 设置 → 导入连接文件 → 确认服务地址 → 测试连接并保存。若浏览器提示，允许扩展访问所选后端。使用本机后端时文件位于 `~/.clipharbor/local.json`。
4. 打开有权下载的视频，点击扩展 → 解析 → 选择清晰度或仅音频 → 开始下载。默认保存到浏览器下载目录下的 `ClipHarbor/`。

## 两条下载路径

- **A · 浏览器直下**。默认按文件顺序处理。单文件直接保存，音视频分离时保存到同一目录，例如 ClipHarbor/示例/示例.mp4 和 ClipHarbor/示例/示例.m4a。多音轨可勾选，额外音轨带编号。WebM 音频使用 .weba。播放器是否自动加载外部音轨取决于其设置。
- **B · 后端补下载**。只有当前轨道没有可用地址、分片无法处理、直连遇到网络或源站错误时才中转该轨，已完成文件不重复下载。取消或本地磁盘出错会停止。手动勾选「始终使用后端下载」会跳过 A。弹窗显示当前模式、文件序号和中转原因。
- **兼容范围**。请使用 Chrome / Edge 120+，前后端均升级到 0.3.0 对应代码。可处理普通 HTTP(S) 文件、可展开的 DASH 分片和部分未加密 HLS 点播（TS 或带初始化段的 fMP4）。不支持的主清单、字节范围等会尝试 B。下载分片只顺序拼接同一轨道的数据，不会将音频和视频混合。旧客户端仍使用兼容接口。
- **站点授权**。需要分片或特殊请求头时，浏览器可能提示允许访问相应媒体域名。此时请核对域名。为这些下载预留本机临时空间及最终文件空间，关闭弹窗不影响后台下载。避免在下载期间重新加载扩展。

## 文件大小与本地工具

服务器按需解析和补下载源流，不提供视频压缩。若网站有同分辨率、同帧率且体积更小的备选流，扩展会标出「较小源」。不同源流的画质和设备兼容性可能有差异。

可选的本地工具在 `local_tools/`，与扩展和服务端独立。Windows 双击 `compress-local.cmd` 选择已有视频，或运行 `python local_tools/compress.py 文件路径`。需安装 Python、FFprobe 和支持 libx265、libvmaf 的 FFmpeg。仅在本机执行有损转码，保留原文件，不上传视频。

## 第一版的边界

只处理单条非直播的公开资源，同一时间一个后端下载，默认成品限制 1 GiB。不上传浏览器 Cookie，不处理 DRM，不保证各地区、登录资源或每个站点都能使用。仅下载获授权的内容。后端做临时处理，不提供持久任务队列。关闭弹窗后后台仍可跟踪下载，退出整个浏览器后取回成品必须在服务端文件过期前重新打开。

使用云端时，所选链接及其查询参数会交给你配置的节点。请勿提交带私人凭据的链接。服务地址和令牌通过个人配置导入，仓库不包含生产凭据、媒体或服务器专有配置。

## 开发测试

在安装了 Python 依赖的虚拟环境中运行以下命令。Node.js 只用于浏览器自动化测试。

```sh
python -m pip install -r backend/requirements-dev.txt
python -m pytest -q
npm ci
npx playwright install chromium
npx playwright test
```

Windows 已有 Edge 时，可跳过下载 Chromium 并在运行 Playwright 前设置 `$env:TEST_EDGE='1'`。测试会复制扩展到隔离目录，预先声明测试服务器权限，模拟 CDN 下载事件以验证回退，不会修改自己日常使用的浏览器配置。

参考 [yt-dlp](https://github.com/yt-dlp/yt-dlp)、[FFmpeg](https://ffmpeg.org/) 和 [Chrome Downloads API](https://developer.chrome.com/docs/extensions/reference/api/downloads)。
