set +e
cd /opt/fanlink
P="docker compose exec -T postgres psql -U fanlink -d fanlink -At -F ,"
S="select extract(epoch from now()), temp_bytes/1048576.0, blks_read, blks_hit, (select sum(seq_tup_read) from pg_stat_user_tables) from pg_stat_database where datname='fanlink'"
A=$($P -c "$S" </dev/null); (docker stats --no-stream --format '{{.CPUPerc}}' fanlink-postgres-1 </dev/null > /tmp/pgtune-cpu1; sleep 20; docker stats --no-stream --format '{{.CPUPerc}}' fanlink-postgres-1 </dev/null > /tmp/pgtune-cpu2) &
sleep 60
B=$($P -c "$S" </dev/null); wait
python3 - "$A" "$B" <<'PY'
import sys
a=[float(x) for x in sys.argv[1].split(',')]; b=[float(x) for x in sys.argv[2].split(',')]
dt=b[0]-a[0]; dr=b[2]-a[2]; dh=b[3]-a[3]
print(f"ventana {dt:.0f}s temp={(b[1]-a[1])/dt:.1f} MB/s reads={dr*8/1024/dt:.1f} MB/s hit={100*dh/(dh+dr):.2f}% seq_tup={(b[4]-a[4])/dt:.0f}/s")
PY
echo "CPU postgres: $(cat /tmp/pgtune-cpu1) $(cat /tmp/pgtune-cpu2)"
$P -c "select 'buffers_usados_aprox='||count(*)*8/1024||'MB' from pg_stat_activity where false" </dev/null >/dev/null
echo "fin $(date +%T)"
