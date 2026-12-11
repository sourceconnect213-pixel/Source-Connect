#!/usr/bin/env bash
# Full local test run, the same two steps as CI: database/security/function tests (vitest), then the browser end-to-end test.
S=${SC_TMP:-/tmp/sc-dev}; mkdir -p "$S"
cd /home/user/Source-Connect || exit 1
bash "$(dirname "$0")/stack-up.sh" > "$S/stack-up.out" 2>&1
(cd supabase/tests && npx vitest run > "$S/vitest.out" 2>&1); echo "vitest exit=$?" | tee -a "$S/vitest.out"
grep -E "Test Files|Tests |FAIL|✗|×" "$S/vitest.out" | head -20
node e2e/supabase-e2e.mjs > "$S/e2e.out" 2>&1; echo "e2e exit=$?" | tee -a "$S/e2e.out"
grep -E "^FAIL|CRASH|ALL .* PASSED|errors:" "$S/e2e.out" | head -30; tail -2 "$S/e2e.out"
