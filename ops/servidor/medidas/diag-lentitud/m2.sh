set +e
cd /opt/fanlink
docker exec fanlink-caddy-1 cat /data/access.log </dev/null > /tmp/diag-caddy.log
echo "caddy log: $(wc -l < /tmp/diag-caddy.log) lineas"
python3 /tmp/diag-an2.py
echo "--- mapeo hash serverFn -> funcion (bundle del contenedor) ---"
for h in $(head -8 /tmp/diag-hashes.txt); do
  f=$(docker exec fanlink-app-1 sh -c "grep -a -l '$h' /app/.output/server/*.mjs /app/.output/server/_chunks/*.mjs /app/.output/server/_ssr/*.mjs 2>/dev/null | head -1")
  ctx=$(docker exec fanlink-app-1 sh -c "grep -a -o -E '.{0,90}$h.{0,60}' $f 2>/dev/null | head -1" | tr -d '\n' | sed -E 's/\?[^ ]*//g' | cut -c1-210)
  echo "$h -> $ctx"
done
echo "--- [fanlink:serverfn] muestras y tiempos ---"
grep -a '\[fanlink:serverfn\]' /tmp/diag-app.log | sed -E 's/^\S+ //; s/\?[^ ]*//g' | head -4 | cut -c1-220
python3 - <<'PY'
import re,collections,statistics
d=collections.defaultdict(list)
for l in open("/tmp/diag-app.log",errors="replace"):
    if "[fanlink:serverfn]" not in l: continue
    m=re.search(r"\[fanlink:serverfn\]\s+(\S+)",l); ms=re.search(r"(?:ms|dur\w*)=(\d+)",l)
    if m and ms: d[m.group(1)[:40]].append(int(ms.group(1)))
for k,v in sorted(d.items(),key=lambda kv:-len(kv[1]))[:12]:
    v.sort(); print(f"{k:40s} n={len(v)} med={int(statistics.median(v))} p90={v[int(.9*(len(v)-1))]} max={v[-1]}")
if not d: print("serverfn: sin campo de tiempo en el log")
PY
echo "--- notif: ritmo ---"
grep -a -c '\[fanlink:notif\]' /tmp/diag-app.log
grep -a '\[fanlink:notif\]' /tmp/diag-app.log | sed -E 's/^\S+ //; s/creator=\S+/creator=X/; s/n=[0-9]+/n=N/' | sort | uniq -c | sort -rn | head -4 | cut -c1-160
echo "######## TTFB ########"
fmt='dns=%{time_namelookup} tcp=%{time_connect} tls=%{time_appconnect} ttfb=%{time_starttransfer} total=%{time_total} http=%{http_code} size=%{size_download}\n'
echo "URL real / (10 peticiones):"; for i in 1 2 3 4 5 6 7 8 9 10; do curl -sS -o /dev/null -w "$fmt" https://app.fanlinkcrm.com/; done
echo "via localhost (resolve 127.0.0.1) / (6):"; for i in 1 2 3 4 5 6; do curl -sS -o /dev/null -w "$fmt" --resolve app.fanlinkcrm.com:443:127.0.0.1 https://app.fanlinkcrm.com/; done
echo "/api/health (5):"; for i in 1 2 3 4 5; do curl -sS -o /dev/null -w "$fmt" https://app.fanlinkcrm.com/api/health; done
A=$(curl -sS https://app.fanlinkcrm.com/ | grep -a -o '/assets/[A-Za-z0-9_.-]*\.js' | head -1)
echo "asset $A (3):"; for i in 1 2 3; do curl -sS -H 'Accept-Encoding: gzip, zstd' -o /dev/null -w "$fmt" https://app.fanlinkcrm.com$A; done
echo "######## POSTGRES ########"
P="docker compose exec -T postgres psql -U fanlink -d fanlink"
$P -At -c "select 'pg_stat_statements='||count(*) from pg_extension where extname='pg_stat_statements'" </dev/null
$P -c "select count(*) total, count(*) filter (where state='active') active, count(*) filter (where state='idle in transaction') idle_in_tx, count(*) filter (where wait_event_type is not null and state='active') waiting from pg_stat_activity where datname='fanlink'" </dev/null
$P -c "select pid, state, now()-query_start as running, wait_event_type wait, left(regexp_replace(query,'[0-9]+','N','g'),130) q from pg_stat_activity where datname='fanlink' and state='active' and pid<>pg_backend_pid() order by query_start limit 8" </dev/null
$P -c "select blks_hit, blks_read, round(100.0*blks_hit/nullif(blks_hit+blks_read,0),2) hit_pct, xact_commit, xact_rollback, deadlocks, temp_files, pg_size_pretty(temp_bytes) temp, tup_returned, tup_fetched, pg_size_pretty(pg_database_size('fanlink')) size from pg_stat_database where datname='fanlink'" </dev/null
$P -c "select relname, pg_size_pretty(pg_total_relation_size(relid)) total, seq_scan, seq_tup_read, idx_scan, n_live_tup, n_dead_tup from pg_stat_user_tables order by seq_tup_read desc limit 8" </dev/null
echo "--- tiempo de consultas simples (psql, ms) ---"
for q in "select 1" "select count(*) from of_session_account" "select count(*) from of_fan_read" "select count(*) from of_earning"; do /usr/bin/time -f "%e s  <- $q" docker compose exec -T postgres psql -U fanlink -d fanlink -At -c "$q" </dev/null >/dev/null; done 2>&1
$P -At -c "show shared_buffers; show work_mem; show max_connections; show effective_cache_size" </dev/null | tr '\n' ' '; echo
