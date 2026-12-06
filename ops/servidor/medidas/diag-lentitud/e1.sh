cd /opt/fanlink 2>/dev/null
date; uptime; echo "HEAD=$(git rev-parse --short HEAD)"
echo "--- app container ---"
docker inspect -f 'started={{.State.StartedAt}} restarts={{.RestartCount}} oom={{.State.OOMKilled}} health={{.State.Health.Status}} exit={{.State.ExitCode}} img={{.Image}}' fanlink-app-1 | cut -c1-200
docker ps -a --format '{{.Names}} {{.Status}}' | cut -c1-80
echo "--- caddy log location ---"
docker inspect -f '{{range .Mounts}}{{.Destination}} {{end}}' fanlink-caddy-1
docker exec fanlink-caddy-1 sh -c 'ls -l /var/log/caddy /data 2>/dev/null | head' 
ls -l /var/log/caddy 2>/dev/null | head
echo "--- caddy docker logs sample ---"
docker logs --tail 2 fanlink-caddy-1 2>&1 | cut -c1-400
echo "--- chrome args sample ---"
docker exec fanlink-app-1 sh -c 'ps -eo pid,ppid,rss,stat,args | grep -a "[c]hrom" | grep -a -v -- "--type=" | cut -c1-260 | head -12'
echo "--- of_session_account columns ---"
docker compose exec -T postgres psql -U fanlink -d fanlink -At -c "select column_name from information_schema.columns where table_name='of_session_account' order by ordinal_position" </dev/null | tr '\n' ' '; echo
echo "--- logs since 23:36 ---"
docker logs --since 2026-12-04T23:36:00+01:00 fanlink-app-1 2>&1 | wc -l
docker logs --since 2026-12-04T23:36:00+01:00 fanlink-app-1 2>&1 | grep -a '\[fanlink:red\] llamada' | head -2 | cut -c1-250
