# Is a backend on this computer reachable by friends, without an account? bash test/tunnel.sh
cd "$(dirname "$0")/../server" || exit 1; log=$(mktemp)
npx wrangler dev --port 8811 --tunnel > "$log" 2>&1 &
for i in $(seq 90); do u=$(grep -o '[a-z0-9-]*\.trycloudflare\.com' "$log" | head -1); [ -n "$u" ] && break; sleep 1; done
[ -z "$u" ] && { cat "$log"; exit 1; }
sleep 10; for i in $(seq 30); do curl -s "https://$u/health" | grep -q ok && break; sleep 2; done
echo "answers at https://$u"; timeout 120 node ../test/rooms.test.cjs "wss://$u"
