set +e
cd /opt/fanlink
P="docker compose exec -T postgres psql -U fanlink -d fanlink -At"
docker logs --since 2026-12-05T00:42:00+01:00 fanlink-app-1 2>&1 | grep -a 'fn=listCreatorChats' > /tmp/pgtune-lcc.txt
python3 - <<'PY'
import re,statistics as s
v=[];e=0
for l in open('/tmp/pgtune-lcc.txt'):
    m=re.search(r'ms=(\d+)',l)
    if m:
        v.append(int(m.group(1))); e+= 'error=' in l
v.sort()
print(f"serverFn listCreatorChats desde 00:42 n={len(v)} mediana={s.median(v):.0f} p90={v[int(len(v)*.9)]} max={v[-1]} errores={e}")
PY
docker exec fanlink-caddy-1 sh -c 'tail -n 6000 /data/access.log' </dev/null 2>/dev/null | python3 -c "
import sys,json,time,statistics as s
now=time.time();v=[]
for l in sys.stdin:
    try:j=json.loads(l)
    except:continue
    if j.get('ts',0)<now-900:continue
    if 'c9bf17fc' in j['request']['uri']: v.append(j['duration']*1000)
v.sort()
print('Caddy listCreatorChats ultimos 15min n=%d mediana=%.0f p90=%.0f'%(len(v),s.median(v),v[int(len(v)*.9)]) if v else 'Caddy: sin muestras')
"
echo "--- top5 pg_stat_statements por tiempo total (queries normalizadas, sin parametros) ---"
$P -F ' | ' -c "select round(total_exec_time/1000) s_total, calls, round(mean_exec_time) ms_medio, round(temp_blks_written*8/1024.0) tempMB, left(regexp_replace(query,'\s+',' ','g'),110) from pg_stat_statements where dbid=(select oid from pg_database where datname='fanlink') order by total_exec_time desc limit 5" </dev/null
echo "--- estado ---"
echo "postgres: $(docker inspect -f '{{.State.Status}} {{.State.Health.Status}} restarts={{.RestartCount}}' fanlink-postgres-1)  app: restarts=$(docker inspect -f '{{.RestartCount}}' fanlink-app-1) started=$(docker inspect -f '{{.State.StartedAt}}' fanlink-app-1)"
echo "shm errors: $(docker logs --since 2026-12-05T00:41:00+01:00 fanlink-postgres-1 2>&1 | grep -a -c 'could not resize')"
echo "errores BD app desde 00:42: $(docker logs --since 2026-12-05T00:42:00+01:00 fanlink-app-1 2>&1 | grep -a -c -E '\[db\] pool error|ECONN')"
echo "sesiones: $($P -F ' ' -c "select count(*) filter (where status='active'),count(*) filter (where session_rejected) from of_session_account" </dev/null)"
df -h /dev/shm 2>/dev/null | tail -1 >/dev/null; docker exec fanlink-postgres-1 df -h /dev/shm </dev/null | tail -1
docker exec fanlink-postgres-1 sh -c 'ls /dev/shm | wc -l' </dev/null
