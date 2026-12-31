# 服务器部署 · Linux / systemd

以下是独占 443 的单用户部署方式。后端也可以[在本地运行](../backend/README.md)。选择仍接收安全更新的操作系统。已有 HTTPS 网关时，可以改用根目录的 Compose 配置并反向代理，避免占用现有 443。

## 1. 准备运行环境

将仓库的 `backend/` 和 `deploy/` 复制到 `/opt/clipharbor/`，由 root 管理程序文件。使用 Python 3.12 创建专用环境。系统 PATH 中需要 FFmpeg 和 FFprobe，可选 Deno；也可以将这些可执行文件放到 `/opt/clipharbor/bin/`。

```sh
cd /opt/clipharbor
python3.12 -m venv venv
venv/bin/python -m pip install -r backend/requirements.txt
mkdir -p /opt/clipharbor-tools
python3.12 -m venv /opt/clipharbor-tools/acme
/opt/clipharbor-tools/acme/bin/pip install 'certbot>=5.4'
```

## 2. HTTPS 证书与服务

使用 [Let's Encrypt 短期 IP 证书](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)。将下方占位地址替换为服务器公网 IPv4。签发和续期时 80 端口必须空闲且可从公网访问，正常运行需要 443。按 Certbot 提示完成首次注册。

```sh
cd /opt/clipharbor
/opt/clipharbor-tools/acme/bin/certbot certonly --standalone \
  --preferred-profile shortlived --ip-address PUBLIC_IPV4 --cert-name clipharbor
bash deploy/install.sh
systemctl status clipharbor --no-pager
systemctl list-timers clipharbor-renew.timer
/opt/clipharbor-tools/acme/bin/certbot renew --cert-name clipharbor --dry-run
```

安装脚本创建低权限服务用户和 `/etc/clipharbor/service.env`。仅首次生成密钥。通过受信任的 SSH 连接读取该文件的 CLIP_TOKEN 值，在扩展中填写 `https://公网地址` 与密钥。不要把生产配置放入仓库。也可按 [前端说明](../frontend/README.md) 制作私有连接文件。

定时器每天检查两次，续期成功后更新证书副本并重启后端。重启会终止运行中的下载、使旧票据失效，已完成且未过期的文件可以重新申请票据。查看日志请使用 `journalctl -u clipharbor -u clipharbor-renew`。不要在代理或其他日志中记录票据、Authorization 和原始请求体。

## 3. 更新与停用

替换后端代码，重新安装 requirements，执行 `systemctl restart clipharbor`。若修改单元文件，在确认没有正在下载的任务后重新运行 `bash deploy/install.sh`。如需轮换密钥，替换环境文件的 CLIP_TOKEN 并重启，随后在客户端更新。停用服务和定时器可用 `systemctl disable --now clipharbor.service clipharbor-renew.timer`。
