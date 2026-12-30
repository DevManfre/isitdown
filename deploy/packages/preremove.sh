#!/bin/sh
# Stops the service on a removal, not on an upgrade (postinstall restarts it).
#   deb: $1 = remove | upgrade | …      rpm: $1 = 0 on a removal, 1 on an upgrade
set -e

if [ "$1" = remove ] || [ "$1" = 0 ]; then
  if [ -d /run/systemd/system ]; then
    systemctl disable --now isitdown.service || true
  fi
fi
