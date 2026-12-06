set +e
# Pull relevant log lines since deploy without secrets
# Don't print URLs with query strings, cookies, tokens
docker logs --since 2026-12-05T16:41:00+01:00 fanlink-app-1 2>&1 | \
  grep -a -E '\[fanlink:(serverfn|red|api2|vault|chat)\]|api2|onlyfans|Decodo|proxy' | \
  sed -E 's/\?[^ ]*//g; s/(cookie|token|authorization|password|proxy.?pass|PROXY_)[^= ]*=[^ ]*/\1=***/gi' | \
  cut -c1-200 | head -80
echo '======= TAGS ======='
docker logs --since 2026-12-05T16:41:00+01:00 fanlink-app-1 2>&1 | \
  grep -a -oE '\[fanlink:[a-z0-9:_-]+\]' | sort | uniq -c | sort -rn | head -40
echo '======= serverfn names ======='
docker logs --since 2026-12-05T16:41:00+01:00 fanlink-app-1 2>&1 | \
  grep -a '\[fanlink:serverfn\]' | grep -a -oE 'fn=[A-Za-z0-9_]+' | sort | uniq -c | sort -rn
