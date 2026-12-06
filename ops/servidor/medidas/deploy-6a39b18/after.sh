cd /opt/fanlink
date '+%T'
# serverFn since deploy (>16:42 to skip warm-up)
docker logs --since 2026-12-05T16:42:00+01:00 fanlink-app-1 2>&1 | grep -a 'fn=listCreatorChats' > /tmp/d6-lcc2.txt
python3 - <<'PY'
import re,statistics as s
v=[];e=0
for l in open('/tmp/d6-lcc2.txt'):
    m=re.search(r'ms=(\d+)',l)
    if m: v.append(int(m.group(1))); e+='error=' in l
v.sort()
print(f"serverFn listCreatorChats n={len(v)} mediana={s.median(v):.0f} p90={v[int(len(v)*.9)]} max={v[-1]} errores={e}" if v else "serverFn: sin muestras")
PY
docker logs --since 2026-12-05T16:42:00+01:00 fanlink-app-1 2>&1 | grep -a -o 'fn=[A-Za-z]* ' | sort | uniq -c | sort -rn | head -5
docker exec fanlink-caddy-1 sh -c 'tail -n 40000 /data/access.log' </dev/null 2>/dev/null | python3 -c "
import sys,json,statistics as s,datetime
t0=datetime.datetime(2026,12,5,15,42,tzinfo=datetime.timezone.utc).timestamp();lcc=[];allr=[];st={};bad=[];fns={}
for l in sys.stdin:
    try:j=json.loads(l)
    except:continue
    if not j.get('logger','').startswith('http.log.access') or j.get('ts',0)<t0:continue
    d=j['duration']*1000;allr.append(d);c=j.get('status',0);st[c]=st.get(c,0)+1
    u=j['request']['uri'].split('?')[0]
    if c>=500: bad.append((c,u[:60]))
    if u.startswith('/_serverFn/'): fns.setdefault(u[:25],[]).append(d)
    if 'c9bf17fc' in u: lcc.append(d)
for n,v in (('Caddy listCreatorChats(c9bf17fc)',lcc),('Caddy todas',allr)):
    v.sort(); print('%s n=%d mediana=%.0f p90=%.0f'%(n,len(v),s.median(v),v[int(len(v)*.9)]) if v else n+': sin muestras')
print('status',st,'5xx',bad[:5])
for k,v in sorted(fns.items(),key=lambda x:-len(x[1]))[:4]: v.sort(); print(' ',k,len(v),'med=%.0f'%s.median(v))
"
for i in 1 2 3; do docker stats --no-stream --format '{{.Name}} {{.CPUPerc}}' fanlink-postgres-1 </dev/null; sleep 5; done
P="docker compose exec -T postgres psql -U fanlink -d fanlink -At -F ' '"
echo "sesiones active/live/rejected/total: $($P -c "select count(*) filter (where status='active'), count(*) filter (where connection_status='live'), count(*) filter (where session_rejected), count(*) from of_session_account" </dev/null)"
echo "supervisores abiertos: $(docker logs fanlink-app-1 2>&1 | grep -a 'supervisor perfil=.* estado=abierto' | grep -a -o 'perfil=[0-9a-f]\{8\}' | sort -u | wc -l)  otros estados: $(docker logs fanlink-app-1 2>&1 | grep -a 'supervisor perfil=.* estado=' | grep -a -v 'estado=abierto' | grep -a -o 'estado=[a-z_]*' | sort | uniq -c | tr '\n' ' ')"
echo "logins: $(docker logs fanlink-app-1 2>&1 | grep -a -c '\[fanlink:login\]')"
echo "errores app: $(docker logs fanlink-app-1 2>&1 | grep -a -c -E 'Error|ERROR|error=si|pool error')"
docker logs fanlink-app-1 2>&1 | grep -a -E 'Error|ERROR|error=si|pool error' | sed -E 's/\?[^ ]*//g;s/[0-9a-f]{20,}/<id>/g' | cut -c1-140 | sort | uniq -c | sort -rn | head -8
curl -sS -o /dev/null -w 'health %{http_code} %{time_total}s\n' https://app.fanlinkcrm.com/api/health
curl -sS -o /dev/null -w 'home %{http_code} %{time_total}s\n' https://app.fanlinkcrm.com/
docker inspect -f 'app restarts={{.RestartCount}} health={{.State.Health.Status}}' fanlink-app-1
docker inspect -f 'postgres restarts={{.RestartCount}} health={{.State.Health.Status}} started={{.State.StartedAt}}' fanlink-postgres-1
