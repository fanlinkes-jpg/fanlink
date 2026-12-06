cd /opt/fanlink
P="docker compose exec -T postgres psql -U fanlink -d fanlink -At"
$P -c "select indexrelid::regclass, indisvalid from pg_index where indrelid='of_chat_message'::regclass" </dev/null
$P -c "select name, applied_at from _migrations where name>='0085' order by name" </dev/null
git diff --quiet daa3466 6a39b18 -- docker-compose.yml && echo "compose sin cambios entre daa3466 y 6a39b18"
stat -c '%y' .env
