# 后端 · 同一份代码可在本地或服务器部署

Python 3.12，FFmpeg 与 FFprobe 需要在 PATH。部分网站还需要 Deno 及 yt-dlp 的 JavaScript 支持。依赖已包含 yt-dlp 默认组件，可按需安装 [Deno](https://deno.com/)。所有命令从仓库根目录执行。

## 本地部署

Windows PowerShell

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r backend/requirements.txt
.\.venv\Scripts\python -m backend.local
```

Linux / macOS

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
.venv/bin/python -m backend.local
```

仅监听 `127.0.0.1:8765`。首次启动自动创建随机密钥和 `~/.clipharbor/local.json`，可在浏览器扩展设置中导入。保持终端运行，Ctrl+C 停止。Windows 的 `~` 指当前用户的主目录。更新密钥时先停止服务，移走旧连接文件，再运行启动命令并重新导入。

## Docker Compose

可在本地或服务器使用。先在当前环境设置随机 `CLIP_TOKEN`，至少 32 个 ASCII 字符，例如在 PowerShell 中运行以下命令。

```powershell
$env:CLIP_TOKEN = python -c "import secrets; print(secrets.token_urlsafe(36))"
docker compose up -d --build
```

Compose 仅映射本机 8765，浏览器设置使用相同密钥。容器包含 FFmpeg，未预装 Deno。服务器使用时须由 HTTPS 反向代理转发到本机 8765。也可不装 Docker，按 [systemd 服务器部署](../deploy/README.md) 运行。

## 接口

除健康检查和临时下载票据外，所有请求需要 `Authorization: Bearer <CLIP_TOKEN>`。POST 发送 JSON。只启动一个 ASGI 进程，任务索引在内存中。

| 方法与路径 | 用途 |
| --- | --- |
| GET /health | 进程存活 |
| GET /api/check | 验证密钥和 FFmpeg 可用性 |
| POST /api/parse | 传 `{"url":"https://…"}`，返回标题、封面、时长、格式列表与 audioTracks。每个格式的 primary 是首文件，audioId 指向默认外部音轨。用轨道的 id 作为 trackId |
| POST /api/jobs | 传 url、key 和 trackId，按格式编号单独补下该轨道，返回任务 id。省略 trackId 时兼容旧版合并请求 |
| GET /api/jobs/{id} | 当前阶段、字节数、速度、结果或错误 |
| DELETE /api/jobs/{id} | 取消任务并清理临时目录 |
| POST /api/jobs/{id}/ticket | 发送 `{}`，完成后取得 5 分钟有效的下载路径 |
| GET /file/{ticket} | 凭短期票据取回文件，不要分享链接 |

`CLIP_DATA` 指向专用的临时目录，`CLIP_MAX_MB` 默认 1024，限制每条流和最终文件。任务最长 30 分钟，成品保留约 1 小时，重启会恢复未过期且已完成的文件索引，运行中任务及旧票据不恢复。分片和合并可能需要成品大小数倍的磁盘空间。

这是个人自用服务。只接受常规公网 HTTP(S) 链接，限制 Python 工作进程的网络目的地，未提供完整容器网络隔离或多租户配额。不要作为匿名公共代理开放，避免使用 root 运行后端。对外部署建议另加出口网络策略和请求频率限制。
