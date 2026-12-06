set +e
docker exec fanlink-app-1 sh -c "grep -a -h -o -E 'id: \"c9bf17fc[0-9a-f]*\",.{0,160}' /app/.output/server/_chunks/*.mjs /app/.output/server/_ssr/*.mjs /app/.output/server/*.mjs 2>/dev/null | head -1" | sed -E 's/c9bf17fc[0-9a-f]*/c9bf17fc…/' | tr '\n' ' ' | cut -c1-260; echo
for h in bc32c6c0 1b7d7a85 4461229c 91438f78 660d2259 f250419c 522ab13a 5b913327; do echo -n "$h: "; docker exec fanlink-app-1 sh -c "grep -a -h -o -E '.{0,40}$h[0-9a-f]*.{0,160}' /app/.output/server/_chunks/*.mjs /app/.output/server/_ssr/*.mjs 2>/dev/null | grep -a -o -E 'functionName: \"[A-Za-z]+\"|name: \"[A-Za-z]+\"|[A-Za-z]+_createServerFn' | head -1"; echo; done
python3 - <<'PY'
import json,datetime
from zoneinfo import ZoneInfo
M=ZoneInfo("Europe/Madrid"); S=datetime.datetime(2026,12,4,22,42,25,tzinfo=datetime.timezone.utc).timestamp()
import collections; c=collections.Counter(); ex=[]
for l in open("/tmp/diag-caddy.log",errors="replace"):
    try: j=json.loads(l)
    except: continue
    if j.get("ts",0)<S or "access" not in str(j.get("logger")): continue
    if "fanlinkcrm" not in j.get("request",{}).get("host",""): continue
    if j.get("status") in (502,499) or j.get("duration",0)>20:
        u=j["request"]["uri"].split("?")[0][:45]; t=datetime.datetime.fromtimestamp(j["ts"],M).strftime("%H:%M:%S")
        ex.append((t,j.get("status"),round(j.get("duration",0),1),u))
for e in ex[:16]: print(*e)
PY
echo "caddy errores desde 23:42: $(docker logs --since 2026-12-04T23:42:00+01:00 fanlink-caddy-1 2>&1 | grep -a -c '"level":"error"')"
docker logs --since 2026-12-04T23:42:00+01:00 fanlink-caddy-1 2>&1 | grep -a '"level":"error"' | grep -a -o -E '"msg":"[^"]{0,90}' | sort | uniq -c | sort -rn | head -4
echo "chat-live/vault-media por minuto (pico) ya visto. Tamanio medio respuesta chats: $((347247*1024/983/1024)) KB"
rm -f /tmp/diag-*.sh /tmp/diag-*.py /tmp/diag-*.log /tmp/diag-ps.txt /tmp/diag-hashes.txt
