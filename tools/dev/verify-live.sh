#!/usr/bin/env bash
# Is the staging site serving exactly what is in the repository? (byte comparison, plus the response headers)
cd /home/user/Source-Connect || exit 1
B=https://source-connect-915.pages.dev; T=$(mktemp -d); bad=0
for f in google14ad7712a7221b6e.html js/app.js js/api.js js/store.js js/supabase-backend.js js/intro.js js/img-anim.js js/pw-toggle.js js/config.js js/globe.js js/globe-data.js css/style.css admin/admin.js admin/admin.css admin/admin-glass.css admin/login-fx.js assets/banners/11-11-special-offer.jpg; do
  mkdir -p "$T/$(dirname "$f")"; curl -s -o "$T/$f" "$B/$f?cb=$RANDOM"
  if cmp -s "$T/$f" "$f"; then echo "same  $f"; else echo "DIFF  $f"; bad=1; fi
done
curl -sL "$B/?cb=$RANDOM" | cmp -s - index.html && echo "same  index.html" || { echo "DIFF  index.html"; bad=1; }
curl -sL "$B/admin/?cb=$RANDOM" | cmp -s - admin/index.html && echo "same  admin/index.html" || { echo "DIFF  admin/index.html"; bad=1; }
echo "--- headers /"; curl -sI "$B/" | grep -i '^x-robots-tag\|^x-frame-options\|^strict-transport\|^x-content-type\|^referrer-policy'
echo "--- headers /admin/"; curl -sI "$B/admin/" | grep -i '^x-robots-tag\|^cache-control'
[ $bad = 0 ] && echo "LIVE == REPO" || echo "LIVE DIFFERS"
