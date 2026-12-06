set +e
cd /opt/fanlink
date
P="docker compose exec -T postgres psql -U fanlink -d fanlink"
echo "--- version / ajustes ---"
$P -At -c "select version()" </dev/null | cut -c1-120
for k in shared_buffers work_mem shared_preload_libraries effective_cache_size max_connections max_parallel_workers_per_gather max_worker_processes maintenance_work_mem huge_pages; do echo "$k=$($P -At -c "show $k" </dev/null)"; done
echo "--- fuente de los ajustes (default/config file/command line) ---"
$P -At -F ' = ' -c "select name, source from pg_settings where name in ('shared_buffers','work_mem','effective_cache_size','shared_preload_libraries')" </dev/null
echo "--- compose: postgres service ---"
awk '/^  postgres:/{f=1;print;next} f&&/^  [a-z]/{f=0} f' docker-compose.yml | sed -E 's/(PASSWORD|SECRET|KEY)([A-Z_]*)[:=] *.*/\1\2: [omitido]/' | cut -c1-150
echo "--- docker inspect postgres ---"
docker inspect -f 'Memory={{.HostConfig.Memory}} MemSwap={{.HostConfig.MemorySwap}} ShmSize={{.HostConfig.ShmSize}} Cmd={{json .Config.Cmd}} Entry={{json .Config.Entrypoint}} Image={{.Config.Image}}' fanlink-postgres-1 | cut -c1-300
docker inspect -f '{{range .Mounts}}{{.Type}}:{{.Destination}} {{end}}' fanlink-postgres-1
docker exec fanlink-postgres-1 df -h /dev/shm | tail -1
echo "--- compose config postgres (command/mem/shm) ---"
docker compose config 2>/dev/null | awk '/^  postgres:/{f=1;next} f&&/^  [a-z]/{f=0} f' | grep -a -E 'command|mem_limit|shm_size|deploy|memory|- -c|-c ' | head
echo "--- host RAM / otros contenedores ---"
free -m | sed -n 2p; docker stats --no-stream --format '{{.Name}} {{.MemUsage}}' | cut -c1-70
echo "--- paquete trae pg_stat_statements ---"
docker exec fanlink-postgres-1 sh -c 'ls $(pg_config --pkglibdir 2>/dev/null || echo /usr/lib/postgresql/*/lib) 2>/dev/null | grep -a pg_stat_statements; ls $(pg_config --sharedir 2>/dev/null || echo /usr/share/postgresql/*)/extension 2>/dev/null | grep -a pg_stat_statements | head -3' </dev/null
$P -At -c "select name, default_version, installed_version from pg_available_extensions where name='pg_stat_statements'" </dev/null
echo "--- postgresql.auto.conf actual ---"
docker exec fanlink-postgres-1 sh -c 'cat $PGDATA/postgresql.auto.conf 2>/dev/null | grep -a -v "^#"' </dev/null
echo "--- postgresql.conf includes / -c en ps ---"
docker exec fanlink-postgres-1 sh -c 'ps -o args= -p 1 | cut -c1-200' </dev/null
echo "--- pending restart / app ---"
docker inspect -f 'app started={{.State.StartedAt}} restarts={{.RestartCount}}' fanlink-app-1
