# The backend on this computer, with every one of its tests: bash test/backend.sh
cd "$(dirname "$0")/../server" || exit 1; port=${PORT:-8799}; tmp=$(mktemp -d)
npx wrangler dev --port $port --ip 127.0.0.1 --persist-to "$tmp/state" > "$tmp/log" 2>&1 & w=$!
for i in $(seq 120); do curl -s http://127.0.0.1:$port/health | grep -q ok && break; sleep 0.5; done
for t in admins members rooms server vault; do ( node ../test/$t.test.cjs ws://127.0.0.1:$port > "$tmp/$t" 2>&1; echo "exit $?" >> "$tmp/$t" ) & p="$p $!"; done; wait $p
sleep 60 # the server counts how often one computer connects in a minute
for t in chat places; do node ../test/$t.test.cjs ws://127.0.0.1:$port > "$tmp/$t" 2>&1; echo "exit $?" >> "$tmp/$t"; done # places opens the most, and waits when it is told to
for t in admins chat members places rooms server vault; do echo "== $t"; cat "$tmp/$t"; done
[ -n "$WINDIR" ] && taskkill //PID "$(cat /proc/$w/winpid)" //T //F > /dev/null 2>&1; kill $w 2>/dev/null
echo "== people"; node ../test/people.test.cjs; bad=$?
for t in admins chat members places rooms server vault; do tail -1 "$tmp/$t" | grep -q "exit 0" || bad=1; done; exit $bad
