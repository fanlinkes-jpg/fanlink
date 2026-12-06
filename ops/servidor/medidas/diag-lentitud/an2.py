import re, sys, json, statistics, collections, datetime, subprocess
from zoneinfo import ZoneInfo
MAD=ZoneInfo("Europe/Madrid")
START=datetime.datetime(2026,12,4,22,42,25,tzinfo=datetime.timezone.utc).timestamp()
def pct(v,p):
    v=sorted(v); k=max(0,min(len(v)-1,int(round(p/100*(len(v)-1))))); return v[k]
def st(v,unit=1000.0,suf="ms"):
    if not v: return "n=0"
    return f"n={len(v)} med={statistics.median(v)*unit:.0f}{suf} p90={pct(v,90)*unit:.0f}{suf} max={max(v)*unit:.0f}{suf}"
# caddy access log
grp=collections.defaultdict(list); permin=collections.defaultdict(collections.Counter); stat=collections.Counter(); n=0
bytes_by=collections.Counter()
for line in open("/tmp/diag-caddy.log",errors="replace"):
    try: j=json.loads(line)
    except Exception: continue
    if j.get("ts",0)<START or not str(j.get("logger","")).startswith("http.log.access"): continue
    rq=j.get("request",{}); host=rq.get("host","")
    if "fanlinkcrm.com" not in host: continue
    uri=re.sub(r"\?.*","",rq.get("uri","")); m=rq.get("method")
    if uri.startswith("/_serverFn/"): key=f"{m} /_serverFn/{uri[11:19]}"
    elif uri.startswith("/assets/"): key=f"{m} /assets/*"
    else: key=f"{m} {uri[:60]}"
    d=j.get("duration",0); grp[key].append(d); n+=1; stat[j.get("status")]+=1; bytes_by[key]+=j.get("size",0)
    t=datetime.datetime.fromtimestamp(j["ts"],MAD).strftime("%H:%M")
    permin[key][t]+=1
print(f"== Caddy access.log (app.fanlinkcrm.com) desde 23:42 Madrid: {n} peticiones; estados {dict(stat)}")
allv=[x for v in grp.values() for x in v]; print("TODAS duracion handler:",st(allv))
print("== por endpoint (duracion Caddy total, incluye espera al upstream) ==")
for k,v in sorted(grp.items(), key=lambda kv:-len(kv[1]))[:18]:
    mx=max(permin[k].values()); print(f"{k:42s} {st(v)}  max/min={mx}  KB={bytes_by[k]//1024}")
print("== mas lentos por mediana (n>=5) ==")
for k,v in sorted([kv for kv in grp.items() if len(kv[1])>=5], key=lambda kv:-statistics.median(kv[1]))[:8]: print(f"{k:42s} {st(v[:])}")
print("== peticiones >2 s ==")
slow=[(k,x) for k,v in grp.items() for x in v if x>2]; print(len(slow), collections.Counter(k for k,_ in slow).most_common(6))
# top hash per minute (listCreatorSessions-like)
top=sorted(grp.items(), key=lambda kv:-len(kv[1]))[0][0]
print("== endpoint mas frecuente:",top," por minuto (muestra) ==")
print(sorted(permin[top].items())[-8:])
open("/tmp/diag-hashes.txt","w").write("\n".join(k.split("/_serverFn/")[1] for k,v in sorted(grp.items(), key=lambda kv:-len(kv[1])) if "/_serverFn/" in k)[:2000])
