set +e
cd /opt/fanlink
P="docker compose exec -T postgres psql -U fanlink -d fanlink -At -v ON_ERROR_STOP=1"
echo "--- indices antes ---"; $P -c "select indexrelid::regclass from pg_index where indrelid='of_chat_message'::regclass" </dev/null
for SQL in \
 "create index concurrently if not exists of_chat_message_thread_sent_idx on of_chat_message (creator_id, thread_key, sent_at desc, message_key desc)" \
 "create index concurrently if not exists of_chat_message_synced_idx on of_chat_message (creator_id, synced_at desc)"; do
  T0=$(date +%s.%N); echo "inicio $(date +%T)"
  $P -c "$SQL" </dev/null; RC=$?
  echo "rc=$RC duracion=$(python3 -c "print(round($(date +%s.%N)-$T0,1))")s"
  [ $RC -ne 0 ] && { echo PARO; break; }
done
echo "--- invalidos ---"; $P -c "select indexrelid::regclass from pg_index where not indisvalid and indrelid = 'of_chat_message'::regclass" </dev/null
echo "--- indices despues ---"; $P -c "select indexrelid::regclass, indisvalid, indisready, pg_size_pretty(pg_relation_size(indexrelid)) from pg_index where indrelid='of_chat_message'::regclass" </dev/null
