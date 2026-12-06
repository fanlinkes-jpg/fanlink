set +e
cd /opt/fanlink
docker exec fanlink-caddy-1 sh -c 'tail -c 300 /data/access.log | head -c 0; head -c 300 /data/access.log | head -c 0' </dev/null
python3 - <<'PY'
import json
n=0
for l in open("/tmp/diag-caddy.log",errors="replace"):
    try: j=json.loads(l)
    except Exception: continue
    n+=1
    if n in (1,5000): print("ejemplo logger=",j.get("logger"),"host=",j.get("request",{}).get("host"),"ts=",j.get("ts"))
PY
sed -i 's/if j.get("ts",0)<START/if j.get("ts",0)<START/' /tmp/diag-an2.py
python3 /tmp/diag-an2.py 2>&1 | cut -c1-200
echo "--- mapeo hash -> funcion ---"
for h in $(head -8 /tmp/diag-hashes.txt 2>/dev/null); do
  f=$(docker exec fanlink-app-1 sh -c "grep -a -l '$h' /app/.output/server/*.mjs /app/.output/server/_chunks/*.mjs /app/.output/server/_ssr/*.mjs 2>/dev/null | head -1")
  ctx=$(docker exec fanlink-app-1 sh -c "grep -a -o -E '.{0,100}$h.{0,40}' $f 2>/dev/null | head -1" | tr -d '\n' | sed -E 's/\?[^ ]*//g' | cut -c1-190)
  echo "$h -> ${ctx:-sin contexto}"
done
echo "--- EXPLAIN ANALYZE (SELECT, solo lectura) de la consulta de listChats modo full para Allison (9cw36tp) ---"
docker compose exec -T postgres psql -U fanlink -d fanlink <<'SQL' 2>&1 | cut -c1-200
set statement_timeout='20s';
select creator_id, count(*) msgs, count(distinct thread_key) threads from of_chat_message group by 1 order by 2 desc;
explain (analyze, buffers, costs off) select creator_id, message_key, thread_key, body, sent_at, media_preview, media_json, reply_body from (select m.*, row_number() over (partition by m.creator_id, m.thread_key order by m.sent_at desc) as recent_rank from of_chat_message m left join staff_profile p on p.user_id = m.author_id where m.creator_id in ('9cw36tp')) recent where recent_rank <= 40 order by sent_at;
SQL
