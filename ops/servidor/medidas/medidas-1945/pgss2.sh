cd /opt/fanlink
docker compose exec -T postgres psql -U fanlink -d fanlink -At -F ' | ' -c "select calls, round(mean_exec_time)::int, round(max_exec_time)::int, left(regexp_replace(query, E'\\\\s+', ' ', 'g'), 140) from pg_stat_statements where query ilike '%spent%' or query ilike '%spend%' or query ilike '%vault%' or query ilike '%row_number%' order by total_exec_time desc limit 15" </dev/null
