#!/bin/sh
set -eu
for file in privkey.pem fullchain.pem; do
    install -o root -g clipharbor -m 0640 "/etc/letsencrypt/live/clipharbor/$file" "/etc/clipharbor/$file"
done
systemctl try-restart clipharbor.service
