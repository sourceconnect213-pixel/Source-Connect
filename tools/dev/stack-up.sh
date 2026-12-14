#!/usr/bin/env bash
# Starts the local Supabase test stack, the Edge Functions (test-only settings) and the two local site servers.
# Safe to run again: each part is skipped when it is already up.
S=${SC_TMP:-/tmp/sc-dev}; mkdir -p "$S"
cd /home/user/Source-Connect || exit 1
if ! docker info >/dev/null 2>&1; then (nohup dockerd > "$S/dockerd.log" 2>&1 &); for i in $(seq 1 40); do docker info >/dev/null 2>&1 && break; sleep 1; done; fi
if ! curl -fs -o /dev/null http://127.0.0.1:54321/rest/v1/ -H "apikey: x" 2>/dev/null && ! docker ps --format '{{.Names}}' | grep -q supabase_kong; then
  timeout 600 npx -y supabase@2.122.1 start -x studio,imgproxy,vector,logflare,mailpit > "$S/sb-start.log" 2>&1
fi
for i in $(seq 1 60); do docker ps --format '{{.Names}} {{.Status}}' | grep -q "supabase_auth.*healthy" && break; sleep 2; done
printf '%s\n' PAYHERE_MODE=sandbox PAYHERE_LIVE_APPROVED=false PAYHERE_MERCHANT_ID=1211149 PAYHERE_MERCHANT_SECRET=local-test-secret-not-real \
  PUBLIC_SITE_URL=http://127.0.0.1:8000 SITE_ORIGINS=http://127.0.0.1:8000,http://localhost:8000 ORDER_RATE_LIMIT_PER_MIN=1000 > supabase/functions/.env
if ! curl -fs -o /dev/null -X OPTIONS http://127.0.0.1:54321/functions/v1/checkout; then
  (nohup npx -y supabase@2.122.1 functions serve --env-file supabase/functions/.env > "$S/functions.log" 2>&1 &)
  for i in $(seq 1 60); do curl -fs -o /dev/null -X OPTIONS http://127.0.0.1:54321/functions/v1/checkout && break; sleep 2; done
fi
curl -s -o /dev/null http://127.0.0.1:8000/ || (nohup python3 -m http.server 8000 --bind 127.0.0.1 > "$S/site8000.log" 2>&1 &)
curl -s -o /dev/null http://127.0.0.1:8765/ || (nohup python3 -m http.server 8765 --bind 127.0.0.1 > "$S/site8765.log" 2>&1 &)
sleep 1
echo "containers: $(docker ps --format '{{.Names}}' | wc -l)"
curl -fs -o /dev/null -X OPTIONS http://127.0.0.1:54321/functions/v1/checkout && echo "functions: ready" || echo "functions: NOT ready"
curl -s -o /dev/null -w "site 8000: %{http_code}\n" http://127.0.0.1:8000/
curl -s -o /dev/null -w "site 8765: %{http_code}\n" http://127.0.0.1:8765/
