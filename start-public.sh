#!/bin/bash
# Suno MP3 Downloader v3 — public deployment supervisor.
# Starts the Node server on :3000 and a free Pinggy tunnel (no account)
# that exposes it as a public HTTPS URL. Restarts both if they die.
# Current public URL is written to .deploy/PUBLIC_URL.txt and the
# tunnel log. Free Pinggy tunnels expire after ~60 minutes; on expiry
# this script starts a new tunnel (the URL changes — see DEPLOYMENT.md).
set -u
APP=/home/hatch/workspace/suno-mp3-downloader
DEPLOY=$APP/.deploy
mkdir -p "$DEPLOY"
cd "$APP" || exit 1
while true; do
  if ! curl -s --max-time 3 http://localhost:3000/api/health >/dev/null 2>&1; then
    pkill -f "node server.js" 2>/dev/null; sleep 1
    nohup node server.js >> "$DEPLOY/server.log" 2>&1 &
    sleep 2
  fi
  if ! pgrep -f "a.pinggy.io" >/dev/null 2>&1; then
    nohup ssh -p 443 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null \
      -o ServerAliveInterval=20 -o ServerAliveCountMax=3 -o ExitOnForwardFailure=yes \
      -o ProxyCommand="/home/hatch/.local/bin/ssh-proxy.py %h %p" \
      -R0:localhost:3000 a.pinggy.io >> "$DEPLOY/pinggy.log" 2>&1 &
    sleep 20
  fi
  grep -oE "https://[a-z0-9.-]+\.free\.pinggy\.net" "$DEPLOY/pinggy.log" | tail -1 > "$DEPLOY/PUBLIC_URL.txt" 
  sleep 30
done
