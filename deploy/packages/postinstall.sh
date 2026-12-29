#!/bin/sh
# Never enables or starts the service: it has nothing to poll until the
# operator writes config.yml. An upgrade restarts one that is already running.
#   deb: $1 = configure, $2 = the previous version (empty on a first install)
#   rpm: $1 = 1 on a first install, 2 on an upgrade
set -e

if [ -d /run/systemd/system ]; then
  systemctl daemon-reload || true
  systemctl try-restart isitdown.service || true
fi

if [ "$1" = 1 ] || { [ "$1" = configure ] && [ -z "$2" ]; }; then
  cat <<'EOF'
IsItDown is installed but not started. Configure it first:
  sudo cp /etc/isitdown/config.example.yml /etc/isitdown/config.yml   # then edit it
  sudo systemctl enable --now isitdown
EOF
fi
