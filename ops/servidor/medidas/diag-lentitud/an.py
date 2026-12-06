import re, sys, json, statistics, collections, subprocess, datetime
from zoneinfo import ZoneInfo
MAD=ZoneInfo("Europe/Madrid")
def pct(v,p):
    v=sorted(v); 
    if not v: return None
    k=max(0,min(len(v)-1,int(round(p/100*(len(v)-1)))))
    return v[k]
def stats(v):
    return f"n={len(v)} med={int(statistics.median(v))} p90={pct(v,90)} max={max(v)}" if v else "n=0"
red=re.compile(r"\[fanlink:red\] llamada cuenta=(\S+) tipo=(\S+) (GET|POST|PUT|DELETE|PATCH) (\S+) status=(\d+) ms=(\d+) salida=(\S+)")
rows=[]; tags=collections.Counter(); other=collections.Counter(); perMin=collections.Counter(); redMin=collections.Counter()
for l in open("/tmp/diag-app.log",errors="replace"):
    ts,_,rest=l.partition(" ")
    rest=rest.rstrip()
    try: t=datetime.datetime.fromisoformat(ts[:19]+"+00:00").astimezone(MAD)
    except Exception: continue
    m=re.match(r"\[fanlink:([^\]]+)\]",rest)
    tags[m.group(1) if m else "(sin-tag)"]+=1
    perMin[t.strftime("%H:%M")]+=1
    r=red.search(rest)
    if r:
        acc,tipo,meth,path,st,ms,sal=r.groups(); rows.append((t,acc[:8],tipo,meth,re.sub(r"\?.*","",path),int(st),int(ms),sal)); redMin[t.strftime("%H:%M")]+=1
    elif re.search(r"error|timeout|ECONN|ETIMEDOUT|fail|no-guardo|\b40[13]\b|\b429\b|reintent|kill|OOM|crash|closed",rest,re.I):
        k=re.sub(r"\b[0-9a-f]{8}-[0-9a-f-]{27}\b","<uuid>",rest)
        k=re.sub(r"[0-9]+","N",k)
        k=re.sub(r"(cookie|token|sign|x-bc|auth[a-z_]*|api[_-]?key|sess(ion)?id|bearer)([=: ]+)[^ ,;\"]+",r"\1\2[omitido]",k,flags=re.I)
        other[k[:200]]+=1
print("== tags (n lineas) =="); print(", ".join(f"{k}={v}" for k,v in tags.most_common(25)))
print(f"== api2/OnlyFans llamadas totales: {len(rows)}  ventana {rows[0][0]:%H:%M:%S}-{rows[-1][0]:%H:%M:%S} ==" if rows else "sin llamadas")
allms=[r[6] for r in rows]; print("TODAS:",stats(allms))
api2=[r[6] for r in rows if r[4].startswith("/api2/")]; print("api2:",stats(api2))
print("estados:",dict(collections.Counter(r[5] for r in rows)))
print("salida:",dict(collections.Counter(r[7] for r in rows)), " tipo:",dict(collections.Counter(r[2] for r in rows)))
print("== por ruta (ms) ==")
by=collections.defaultdict(list)
for r in rows: by[(r[3],r[4])].append(r[6])
for k,v in sorted(by.items(), key=lambda kv:-len(kv[1]))[:22]: print(f"{k[0]} {k[1]:55s} {stats(v)}")
print("== por cuenta (api2 ms) ==")
ba=collections.defaultdict(list)
for r in rows:
    if r[4].startswith("/api2/"): ba[r[1]].append(r[6])
for k,v in sorted(ba.items()): print(k,stats(v))
print("== chats por cuenta ==")
bc=collections.defaultdict(list)
for r in rows:
    if r[4]=="/api2/v2/chats": bc[r[1]].append(r[6])
for k,v in sorted(bc.items()): print(k,stats(v))
print("== no 200 ==")
for r in rows:
    if r[5]!=200: print(f"{r[0]:%H:%M:%S} {r[1]} {r[3]} {r[4]} status={r[5]} ms={r[6]}")
print("== por franja de 5 min (api2 mediana) ==")
bt=collections.defaultdict(list)
for r in rows:
    if r[4].startswith("/api2/"): bt[r[0].strftime("%H:")+f"{(r[0].minute//10)*10:02d}"].append(r[6])
for k,v in sorted(bt.items()): print(k,stats(v))
print("== lineas por minuto (top 6) =="); print(perMin.most_common(6))
print("== llamadas red por minuto (top 6) =="); print(redMin.most_common(6))
print("== errores/avisos repetidos (no red) top 25 ==")
for k,v in other.most_common(25): print(v,k)
