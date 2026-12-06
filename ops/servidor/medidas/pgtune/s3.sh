set -e
cd /opt/fanlink
TS=$(date +%Y%m%d-%H%M%S); umask 077
D=/opt/fanlink-backups/fanlink-pg-before-pgtune-$TS.dump
docker compose exec -T postgres pg_dump -U fanlink -Fc fanlink </dev/null > $D
chmod 600 $D; ls -l $D
L=$(docker compose exec -T postgres pg_restore -l < $D | grep -a -v '^;' | wc -l)
echo "pg_restore --list: entradas=$L tablas=$(docker compose exec -T postgres pg_restore -l < $D | grep -a -c ' TABLE ')  TABLE DATA of_chat_message=$(docker compose exec -T postgres pg_restore -l < $D | grep -a -c 'TABLE DATA public of_chat_message')"
echo "$D" > /tmp/pgtune-dump-path
# baseline 30 s antes del reinicio
P="docker compose exec -T postgres psql -U fanlink -d fanlink -At -F ' '"
q="select extract(epoch from now())::bigint, (select temp_bytes/1048576 from pg_stat_database where datname='fanlink'), (select blks_read from pg_stat_database where datname='fanlink'), (select blks_hit from pg_stat_database where datname='fanlink'), (select seq_tup_read from pg_stat_user_tables where relname='of_chat_message')"
a=$(eval $P -c "\"$q\"" </dev/null); sleep 30; b=$(eval $P -c "\"$q\"" </dev/null)
echo "$a" > /tmp/pgtune-base-a; echo "$b" > /tmp/pgtune-base-b
python3 - <<PY
a="$a".split(); b="$b".split()
dt=int(b[0])-int(a[0]); 
print(f"BASELINE previo {dt}s: temporales={(int(b[1])-int(a[1]))/dt:.1f} MB/s lectura={(int(b[2])-int(a[2]))*8/1024/dt:.1f} MB/s hit_ventana={100*(int(b[3])-int(a[3]))/max(1,(int(b[3])-int(a[3]))+(int(b[2])-int(a[2]))):.1f}% seq_tup/s={(int(b[4])-int(a[4]))/dt:.0f}")
PY
echo "postgres CPU ahora: $(docker stats --no-stream --format '{{.CPUPerc}}' fanlink-postgres-1)"
