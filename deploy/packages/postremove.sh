#!/bin/sh
# `apt purge` also drops the state. config.yml, env and credentials are files
# the operator wrote, not ours: they stay in /etc/isitdown.
set -e

if [ -d /run/systemd/system ]; then
  systemctl daemon-reload || true
fi

if [ "$1" = purge ]; then
  # DynamicUser= keeps the real directory under private/, behind a symlink.
  rm -rf /var/lib/private/isitdown /var/lib/isitdown
fi
