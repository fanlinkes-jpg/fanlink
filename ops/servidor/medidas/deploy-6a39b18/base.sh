set +e
cd /opt/fanlink
SINCE=${1:-30m}
echo "hora $(date '+%F %T %Z')"
docker logs --since $SINCE fanlink-app-1 2>&1 | grep -a 'fn=listCreatorChats' > /tmp/d6-lcc.txt
python3 - <<'PY'
import re,statistics as s
v=[];e=0
for l in open('/tmp/d6-lcc.txt'):
    m=re.search(r'ms=(\d+)',l)
    if m: v.append(int(m.group(1))); e+='error=' in l
v.sort()
print(f"serverFn listCreatorChats n={len(v)} mediana={s.median(v):.0f} p90={v[int(len(v)*.9)]} max={v[-1]} errores={e}" if v else "serverFn: sin muestras")
PY
MIN=$(echo $SINCE | tr -d m)
docker exec fanlink-caddy-1 sh -c 'tail -n 40000 /data/access.log' </dev/null 2>/dev/null | python3 -c "
import sys,json,time,statistics as s
now=time.time();win=int(sys.argv[1])*60;lcc=[];allr=[];st={}
for l in sys.stdin:
    try:j=json.loads(l)
    except:continue
    if not j.get('logger','').startswith('http.log.access'):continue
    if j.get('ts',0)<now-win:continue
    d=j['duration']*1000;allr.append(d);c=j.get('status',0);st[c//100]=st.get(c//100,0)+1
    if 'c9bf17fc' in j['request']['uri'] or 'listCreatorChats' in j['request']['uri']: lcc.append(d)
for n,v in (('Caddy listCreatorChats',lcc),('Caddy todas',allr)):
    v.sort()
    print('%s n=%d mediana=%.0f p90=%.0f'%(n,len(v),s.median(v),v[int(len(v)*.9)]) if v else n+': sin muestras')
print('status por clase',st)
" $MIN
for i in 1 2 3; do docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}}' fanlink-postgres-1 </dev/null; sleep 5; done
