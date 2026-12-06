set +e
docker logs --since 2026-12-05T16:41:00+01:00 fanlink-app-1 2>&1 | grep -a '\[fanlink:red\] llamada' > /tmp/m19-red.txt
docker logs --since 2026-12-05T16:41:00+01:00 fanlink-app-1 2>&1 | grep -a '\[fanlink:serverfn\]' > /tmp/m19-fn.txt
docker logs --since 2026-12-05T16:41:00+01:00 fanlink-app-1 2>&1 | grep -a -E '\[fanlink:(vault|spend)\]' > /tmp/m19-vs.txt
python3 - <<'PY'
import re,statistics as s,collections

def p90(v):
    v=sorted(v)
    return v[int(len(v)*0.9)] if v else None

def summ(v):
    if not v: return "n=0"
    v=sorted(v)
    return f"n={len(v)} mediana={s.median(v):.0f} p90={p90(v)} max={v[-1]}"

# --- red ---
by_tipo=collections.defaultdict(list)
by_cta=collections.defaultdict(list)
by_ruta=collections.defaultdict(list)
by_tipo_cta=collections.defaultdict(list)
status=collections.Counter()
salida=collections.Counter()
err=0
pat=re.compile(r'llamada cuenta=([0-9a-f-]{8})[0-9a-f-]* tipo=(\S+) (GET|POST|PUT|PATCH|DELETE) (\S+) status=(\d+) ms=(\d+)(?: salida=(\S+))?')
n=0
for l in open('/tmp/m19-red.txt'):
    m=pat.search(l)
    if not m: continue
    cta,tipo,meth,ruta,st,ms,sal=m.groups()
    ms=int(ms); n+=1
    status[st]+=1; salida[sal or '?']+=1
    if st!='200' and st!='201': err+=1
    # normalize path ids
    ruta=re.sub(r'/[0-9]{2,}','/:id',ruta)
    ruta=re.sub(r'/[0-9a-f]{8,}','/:id',ruta)
    by_tipo[tipo].append(ms)
    by_cta[cta].append(ms)
    by_ruta[f"{tipo} {meth} {ruta}"].append(ms)
    by_tipo_cta[(tipo,cta)].append(ms)

print(f"=== llamadas OnlyFans desde 16:41 n={n} no-2xx={err} salida={dict(salida)} status={dict(status)}")
print("-- por tipo --")
for k,v in sorted(by_tipo.items(), key=lambda x:-len(x[1])):
    print(f"  {k}: {summ(v)}")
print("-- por ruta (top) --")
for k,v in sorted(by_ruta.items(), key=lambda x:-len(x[1]))[:15]:
    print(f"  {k}: {summ(v)}")
print("-- por cuenta (prefijo 8) --")
for k,v in sorted(by_cta.items(), key=lambda x:-len(x[1])):
    print(f"  {k}: {summ(v)}")
print("-- tipo x cuenta (si n>=5) --")
for (t,c),v in sorted(by_tipo_cta.items(), key=lambda x:(x[0][0],-len(x[1]))):
    if len(v)>=5:
        print(f"  {t} {c}: {summ(v)}")

# --- serverfn ---
print("\n=== serverFn ===")
byfn=collections.defaultdict(list)
errfn=collections.Counter()
for l in open('/tmp/m19-fn.txt'):
    m=re.search(r'fn=(\S+).*ms=(\d+)',l)
    if not m: continue
    byfn[m.group(1)].append(int(m.group(2)))
    if 'error=' in l: errfn[m.group(1)]+=1
for k,v in sorted(byfn.items(), key=lambda x:-len(x[1])):
    e=errfn[k]
    print(f"  {k}: {summ(v)} errores={e}")

print("\n=== vault/spend log lines (sin secretos) ===")
# print structure only
kinds=collections.Counter()
for l in open('/tmp/m19-vs.txt'):
    # keep only keys=values names and ms
    keys=re.findall(r'([a-z_]+)=',l)
    kinds[' '.join(keys[:12])]+=1
for k,c in kinds.most_common(20):
    print(f"  n={c} keys=[{k}]")
# extract ms if present
for tag in ('vault','spend'):
    ms=[]
    for l in open('/tmp/m19-vs.txt'):
        if f'[fanlink:{tag}]' not in l: continue
        m=re.search(r'\bms=(\d+)',l)
        if m: ms.append(int(m.group(1)))
    print(f"  {tag} con ms=: {summ(ms)}")
PY
