cd /opt/fanlink
docker compose exec -T postgres psql -U fanlink -d fanlink -At -F ' | ' -c "
select calls,
       round(mean_exec_time)::int ms_medio,
       round(max_exec_time)::int ms_max,
       round(total_exec_time/1000)::int s_total,
       left(regexp_replace(query,'\s+',' ','g'),120)
from pg_stat_statements
where dbid=(select oid from pg_database where datname='fanlink')
order by total_exec_time desc
limit 10
" </dev/null
echo '--- reset info ---'
docker compose exec -T postgres psql -U fanlink -d fanlink -At -c "select pg_postmaster_start_time() at time zone 'Europe/Madrid'" </dev/null
# stats_reset if available on extension
docker compose exec -T postgres psql -U fanlink -d fanlink -c "\dx+ pg_stat_statements" </dev/null | head
docker compose exec -T postgres psql -U fanlink -d fanlink -At -c "select extversion from pg_extension where extname='pg_stat_statements'" </dev/null
