set +e
cd /opt/fanlink
P="docker compose exec -T postgres psql -U fanlink -d fanlink"
echo "--- indices of_chat_message / thread ---"
$P -At -c "select tablename||' :: '||indexdef from pg_indexes where tablename in ('of_chat_message','of_chat_thread') order by 1" </dev/null | cut -c1-230
$P -c "select attname, avg_width, n_distinct from pg_stats where tablename='of_chat_message' order by avg_width desc limit 6" </dev/null
$P -c "select pg_size_pretty(pg_relation_size('of_chat_message')) heap, pg_size_pretty(pg_total_relation_size('of_chat_message')-pg_relation_size('of_chat_message')) toast_e_idx, (select relpages from pg_class where relname='of_chat_message') pages, (select reltuples::bigint from pg_class where relname='of_chat_message') tuples" </dev/null
echo "--- delta 30 s (tasa actual) ---"
q="select now()::time(0) t, seq_scan, seq_tup_read, idx_scan, (select temp_files from pg_stat_database where datname='fanlink') tf, (select temp_bytes/1048576 from pg_stat_database where datname='fanlink') temp_mb, (select blks_read from pg_stat_database where datname='fanlink') blks_read from pg_stat_user_tables where relname='of_chat_message'"
$P -At -F ' ' -c "$q" </dev/null; sleep 30; $P -At -F ' ' -c "$q" </dev/null
echo "--- codigo listCreatorChats: consultas sobre of_chat_message ---"
git grep -n -E "from of_chat_message|join of_chat_message" HEAD -- server src | grep -a -v test | cut -c1-210 | head -25
