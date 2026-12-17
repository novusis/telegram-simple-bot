#!/usr/bin/env bash
# Run as the user who owns the clone and can use Docker and gcloud.
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
repo="$(pwd -P)"
data="${DATA_DIR:-$HOME/telegram-simple-bot}"
branch="$(git branch --show-current)"
owner="$(id -un)"
[[ "$repo" =~ ^/[a-zA-Z0-9_./-]+$ && "$data" =~ ^/[a-zA-Z0-9_./-]+$ && "$branch" =~ ^[a-zA-Z0-9_./-]+$ ]]
[[ -f "$data/data/app_config_prod.json" ]]
for tool in age gcloud curl python3 docker git; do
    command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
# Test recipient compatibility before enabling the timer.
age -R ops/recipient.txt </dev/null >/dev/null
docker info >/dev/null
git ls-remote --exit-code origin "refs/heads/$branch" >/dev/null
mkdir -p "$data"/{requests,status,ops}
install -m 644 ops/{deploy.py,worker.py,backup.py,recipient.txt} "$data/ops/"
sudo tee /etc/systemd/system/telegram-bot@.service >/dev/null <<EOF
[Unit]
Description=Telegram bot %i
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
User=$owner
WorkingDirectory=$repo
Environment=DATA_DIR=$data DEPLOY_BRANCH=$branch GIT_TERMINAL_PROMPT=0
Environment="PATH=$PATH"
ExecStart=/usr/bin/python3 $data/ops/worker.py %i
TimeoutStartSec=2h
EOF
sudo tee /etc/systemd/system/telegram-bot-queue.path >/dev/null <<EOF
[Unit]
Description=Telegram admin requests
[Path]
PathExists=$data/requests/deploy
PathExists=$data/requests/backup
Unit=telegram-bot@queue.service
[Install]
WantedBy=multi-user.target
EOF
sudo tee /etc/systemd/system/telegram-bot-backup.timer >/dev/null <<EOF
[Unit]
Description=Daily encrypted SQLite snapshot
[Timer]
OnCalendar=*-*-* 03:00:00 UTC
Persistent=true
Unit=telegram-bot@backup.service
[Install]
WantedBy=timers.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable telegram-bot-queue.path telegram-bot-backup.timer
sudo systemctl restart telegram-bot-queue.path telegram-bot-backup.timer
echo "Branch: $branch. Run ./deploy_backend.sh to mount the queue and status directories."
