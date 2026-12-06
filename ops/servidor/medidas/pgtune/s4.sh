set +e
cd /opt/fanlink
P="docker compose exec -T postgres psql -U fanlink -d fanlink -At"
echo "dump previo: $(ls -l $(cat /tmp/pgtune-dump-path) | awk '{print $1,$5}')"
$P -c "alter system set shared_buffers='2GB'" </dev/null
$P -c "alter system set work_mem='32MB'" </dev/null
$P -c "alter system set effective_cache_size='6GB'" </dev/null
$P -c "alter system set shared_preload_libraries='pg_stat_statements'" </dev/null
echo "--- auto.conf ---"; docker exec fanlink-postgres-1 sh -c 'grep -a -v "^#" $PGDATA/postgresql.auto.conf' </dev/null
echo "--- pendientes de reinicio ---"; $P -c "select name, setting, pending_restart from pg_settings where pending_restart" </dev/null
T0=$(date +%s.%N); echo "restart inicio $(date +%T.%N | cut -c1-12)"
docker compose restart postgres 2>&1 | tail -2
T1=$(date +%s.%N)
for i in $(seq 1 300); do
  if docker exec fanlink-postgres-1 pg_isready -U fanlink -d fanlink -q </dev/null 2>/dev/null; then break; fi; sleep 0.2
done
T2=$(date +%s.%N)
echo "restart inicio $(date +%T)  cmd restart terminado en $(echo "$T1-$T0" | bc)s; pg_isready OK a los $(echo "$T2-$T0" | bc)s desde el inicio"
sleep 8
echo "estado: $(docker inspect -f '{{.State.Status}} health={{.State.Health.Status}} restarts={{.RestartCount}} started={{.State.StartedAt}}' fanlink-postgres-1)"
echo "--- logs de arranque postgres (ultimas) ---"
docker logs --since 2m fanlink-postgres-1 2>&1 | grep -a -E 'ERROR|FATAL|PANIC|ready to accept|database system is ready|could not|shutdown|starting' | cut -c1-170 | tail -10
for k in shared_buffers work_mem effective_cache_size shared_preload_libraries max_connections max_parallel_workers_per_gather dynamic_shared_memory_type; do echo "$k=$($P -c "show $k" </dev/null)"; done
