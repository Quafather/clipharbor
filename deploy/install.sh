#!/bin/bash
# Run as root after installing dependencies and provisioning a certificate.
set -eu
cd /opt/clipharbor
id clipharbor >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/clipharbor --shell /sbin/nologin clipharbor
install -d -m 0750 -g clipharbor /etc/clipharbor
if [ ! -e /etc/clipharbor/service.env ]; then
    (umask 077; venv/bin/python -c "import secrets;print('CLIP_TOKEN='+secrets.token_urlsafe(36))" > /etc/clipharbor/service.env)
fi
install -m 0644 deploy/clipharbor*.service deploy/clipharbor-renew.timer /etc/systemd/system/
systemctl daemon-reload
chmod 0755 deploy/install-cert.sh
deploy/install-cert.sh
systemctl enable --now clipharbor.service clipharbor-renew.timer
