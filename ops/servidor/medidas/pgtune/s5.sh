set +e
cd /opt/fanlink
P="docker compose exec -T postgres psql -U fanlink -d fanlink -At"
$P -c "CREATE EXTENSION IF NOT EXISTS pg_stat_statements" </dev/null
$P -c "select extname||' '||extversion from pg_extension where extname='pg_stat_statements'" </dev/null
$P -c "select 'pgss rows='||count(*) from pg_stat_statements" </dev/null
sleep 20
date +%T
echo "app: started=$(docker inspect -f '{{.State.StartedAt}}' fanlink-app-1) restarts=$(docker inspect -f '{{.RestartCount}}' fanlink-app-1) health=$(docker inspect -f '{{.State.Health.Status}}' fanlink-app-1)"
curl -sS -o /dev/null -w 'health https %{http_code} %{time_total}s\n' https://app.fanlinkcrm.com/api/health
echo "--- logs app desde 00:41:15 (BD/errores) ---"
docker logs --since 2026-12-05T00:41:15+01:00 fanlink-app-1 2>&1 | sed -E 's/\?[^ ]*//g' > /tmp/pgtune-app.log
echo "lineas=$(wc -l < /tmp/pgtune-app.log)"
grep -a -i -E 'ECONNREFUSED|terminating connection|connection terminated|Connection terminated|57P01|pool|postgres|database|ECONNRESET|admin' /tmp/pgtune-app.log | cut -c1-200 | sort | uniq -c | sort -rn | head -10
grep -a -E '\[fanlink:serverfn\] fn=listCreatorChats' /tmp/pgtune-app.log | head -4 | cut -c1-120
echo "--- sesiones (SELECT) ---"
$P -F ' ' -c "select count(*) filter (where status='active') active, count(*) filter (where connection_status='live') live, count(*) filter (where session_rejected) rejected, count(*) total from of_session_account" </dev/null
echo "supervisores abiertos (desde arranque app): $(docker logs fanlink-app-1 2>&1 | grep -a 'supervisor perfil=.* estado=abierto' | grep -a -o 'perfil=[0-9a-f]\{8\}' | sort -u | wc -l)  cerrado/otro: $(docker logs fanlink-app-1 2>&1 | grep -a 'supervisor perfil=.* estado=' | grep -a -c -v 'estado=abierto')"
echo "logins desde 00:41: $(grep -a -c '\[fanlink:login\]' /tmp/pgtune-app.log)"
