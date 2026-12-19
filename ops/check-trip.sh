#!/usr/bin/env bash
# Run on the public HTTPS host. Probe the route the actual web process uses.
set -euo pipefail
container=${APP_NAME:-telegram-simple-bot}
endpoint=$(docker exec "$container" python -c '
from data.game_config import GameConfig
from web.trip import valid_endpoint
url = GameConfig.app_optional("web_server", {}).get("trip_endpoint")
if not valid_endpoint(url) or not url.startswith("http://100."):
    raise SystemExit("Check application.web_server.trip_endpoint in the running container")
print(url)')
peer=${endpoint#http://}
peer=${peer%%:*}
if ! ip -4 route get "$peer" | grep -Eq 'dev tailscale0( |$)'; then
  echo "No route to $peer via tailscale0. Check tailscale status." >&2
  exit 1
fi
docker exec "$container" python -c '
import sys
from http.client import HTTPConnection
from urllib.parse import urlsplit
url = urlsplit(sys.argv[1])
conn = HTTPConnection(url.hostname, url.port, timeout=10)
conn.request("POST", url.path, b"{\"action\":\"state\"}", {"Content-Type":"application/json"})
status = conn.getresponse().status
if status != 401:
    raise SystemExit(f"Expected 401 from game API, got {status}")
print("Container -> Treasure Trip OK (401 without Telegram data)")
' "$endpoint"
base=${TRIP_PUBLIC_URL:-https://novusis.ddns.net/trip/}
curl -fsS --max-time 10 "${base%/}/" | grep 'Treasure Trip' >/dev/null
code=$(curl -sS --max-time 12 -o /dev/null -w '%{http_code}' \
  -H 'Content-Type: application/json' -d '{"action":"state"}' "${base%/}/play")
if [[ $code != 401 ]]; then
  echo "Expected 401 from the public gateway, got $code" >&2
  exit 1
fi
echo "Mini App and public gateway OK ($base)"
