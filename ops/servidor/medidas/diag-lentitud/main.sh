set +e
cd /opt/fanlink
S="2026-12-04T23:36:00+01:00"
echo "######## 1 HOST ########"; date; uptime; nproc
free -m; swapon --show 2>/dev/null; df -h / /var/lib/docker 2>/dev/null | sort -u
for f in cpu memory io; do echo "PSI $f: $(cat /proc/pressure/$f 2>/dev/null | head -1)"; done
vmstat 1 3 | tail -3
echo "--- top procesos host por CPU ---"; ps -eo pid,pcpu,pmem,rss,comm --sort=-pcpu | head -6
docker stats --no-stream --format '{{.Name}} cpu={{.CPUPerc}} mem={{.MemUsage}} ({{.MemPerc}}) net={{.NetIO}} blk={{.BlockIO}} pids={{.PIDs}}'
docker inspect -f '{{.Name}} started={{.State.StartedAt}} restarts={{.RestartCount}} oom={{.State.OOMKilled}} health={{if .State.Health}}{{.State.Health.Status}}{{else}}-{{end}}' fanlink-app-1 fanlink-postgres-1 fanlink-caddy-1 fanlink-kuma-1
echo "OOM kernel desde ayer: $(dmesg -T 2>/dev/null | grep -a -i -c -E 'out of memory|oom-kill')  (sin permiso => 0)"
curl -sS -o /dev/null -w 'health local http=%{http_code} t=%{time_total}s\n' --resolve app.fanlinkcrm.com:443:127.0.0.1 https://app.fanlinkcrm.com/api/health
echo "######## 2 CHROMES ########"
docker exec fanlink-app-1 ps -eo pid,ppid,rss,stat,etimes,args </dev/null > /tmp/diag-ps.txt
python3 - <<'PY'
import re,collections
rows=[]
for l in open("/tmp/diag-ps.txt",errors="replace").read().splitlines()[1:]:
    p=l.split(None,5)
    if len(p)<5: continue
    pid,ppid,rss,stat,et=p[:5]; args=p[5] if len(p)>5 else ""
    rows.append((int(pid),int(ppid),int(rss),stat,int(et),args))
by={r[0]:r for r in rows}
kids=collections.defaultdict(list)
for r in rows: kids[r[1]].append(r[0])
chrome=[r for r in rows if re.search(r"chrom|crashpad",r[5])]
print("procesos chrome/crashpad:",len(chrome)," RSS total (suma, con memoria compartida duplicada) MB:",sum(r[2] for r in chrome)//1024)
print("zombies (Z):",[ (r[0],r[5][:40]) for r in rows if "Z" in r[3]])
print("estados:",dict(collections.Counter(r[3][0] for r in chrome)))
types=collections.Counter(re.search(r"--type=(\S+)",r[5]).group(1) if "--type=" in r[5] else ("crashpad" if "crashpad" in r[5] else "main") for r in chrome)
print("por tipo:",dict(types))
roots=[r for r in rows if "/opt/google/chrome/chrome " in r[5]+" " and "--type=" not in r[5]]
def desc(pid):
    out=[pid]
    for k in kids[pid]: out+=desc(k)
    return out
print("== por cuenta (arbol del chrome principal) ==")
tot=0
for r in sorted(roots,key=lambda x:x[0]):
    m=re.search(r"--user-data-dir=\S*?/([0-9a-f]{8})[0-9a-f-]*",r[5])
    acc=m.group(1) if m else "?"
    d=[by[x] for x in desc(r[0]) if x in by]
    rend=sum(1 for x in d if "--type=renderer" in x[5])
    gpu=sum(1 for x in d if "--type=gpu" in x[5])
    mb=sum(x[2] for x in d)//1024; tot+=mb
    zs=sum(1 for x in d if "Z" in x[3])
    port=re.search(r"--remote-debugging-(port|pipe)(=\S+)?",r[5])
    print(f"cuenta={acc} pid={r[0]} edad={r[4]//60}min procesos={len(d)} renderers={rend} rss={mb}MB zombies={zs} cdp={'pipe' if port and port.group(1)=='pipe' else (port.group(0).split('=')[0] if port else 'no')}")
print("suma por cuenta MB:",tot)
others=[r for r in rows if "chrom" not in r[5] and r[2]>150000]
print("otros procesos >150MB:",[(r[0],r[5][:50],r[2]//1024) for r in others])
print("Xvfb/node:",[(r[0],r[5][:40],r[2]//1024) for r in rows if re.search(r"Xvfb|node ",r[5])][:6])
PY
echo "######## 3 SESIONES ########"
docker compose exec -T postgres psql -U fanlink -d fanlink -c "select left(id::text,8) id, creator_id, left(coalesce(label,''),18) label, status, login_in_progress lip, session_rejected rej, has_storage_state storage, connection_status conn, identity_state ident, to_char(last_checked_at at time zone 'Europe/Madrid','MM-DD HH24:MI') checked, left(regexp_replace(coalesce(last_error,''),'[?][^ ]*','','g'),70) last_error from of_session_account order by creator_id" </dev/null
docker logs -t --since "$S" fanlink-app-1 2>&1 | sed -E 's/control=[^ ]+/control=[omitido]/g' > /tmp/diag-app.log
echo "log app: $(wc -l < /tmp/diag-app.log) lineas, primera $(head -1 /tmp/diag-app.log | cut -c1-30)"
echo "--- supervisor por perfil (estados distintos en la ventana) ---"
grep -a -E 'supervisor perfil=[0-9a-f-]+ estado=' /tmp/diag-app.log | sed -E 's/^\S+ //; s/.*perfil=([0-9a-f]{8})[0-9a-f-]* estado=(\S+).*/\1 \2/' | sort | uniq -c
echo "--- sesion/no-guardo/401/403/429/proxy ---"
echo "sesion=no-guardo: $(grep -a -c 'sesion=no-guardo' /tmp/diag-app.log)"
grep -a 'sesion=' /tmp/diag-app.log | sed -E 's/^\S+ //; s/\?[^ ]*//g' | cut -c1-170 | sort | uniq -c | sort -rn | head -8
echo "status 401: $(grep -a -c -E 'status=401' /tmp/diag-app.log)  403: $(grep -a -c -E 'status=403' /tmp/diag-app.log)  429: $(grep -a -c -E 'status=429' /tmp/diag-app.log)  proxy-error: $(grep -a -c -i -E 'proxy.*(error|fall|timeout|refus)|ECONNREFUSED|ETIMEDOUT|ECONNRESET|tunnel' /tmp/diag-app.log)"
echo "--- Jose c312c7d3 ---"
grep -a -E 'c312c7d3' /tmp/diag-app.log | grep -a -v '\[fanlink:red\] llamada' | sed -E 's/^(\S{19})\S* /\1 /; s/\?[^ ]*//g' | grep -a -i -E 'sesion|401|login|navegador|rechaz|caduc|no-guardo|estado|keepalive' | cut -c1-200 | head -12
echo "Jose llamadas no-200: $(grep -a 'cuenta=c312c7d3' /tmp/diag-app.log | grep -a 'llamada' | grep -a -c -v 'status=200')"
echo "######## 4 TIEMPOS ########"
python3 /tmp/diag-an.py
