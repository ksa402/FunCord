# test/native.sh <source> <seconds> <"NAME|FUNCORD_NET">... ; extra env: AUDIO=1 FPS=120 VIEW_ONLY/HOST_ONLY not needed
P=${PEER:-$(dirname "$0")/../native/target/${PROFILE:-fast}/examples/peer.exe}
src=$1; s=$2; shift 2
code=$(node -e 'const a="0123456789ABCDEFGHJKMNPQRSTVWXYZ";console.log([...crypto.getRandomValues(new Uint8Array(16))].map(b=>a[b&31]).join("").match(/.{4}/g).join("-"))')
token=$(node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')
"$P" host "$src" $code $token $((s+4)) ${AUDIO:+audio} & sleep 1
for v in "$@"; do IFS='|' read n net <<<"$v"; ( export NAME=$n; [ -n "$net" ] && export FUNCORD_NET=$net; exec "$P" view $code $s ${W:-${src%x*}} ) & done; wait
