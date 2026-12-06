set -e
cd /opt/fanlink
F=/opt/fanlink-backups/fanlink-pg-before-main-6a39b18-$(date +%Y%m%d-%H%M%S).dump
echo "inicio dump $(date +%T)"
umask 077
docker compose exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' </dev/null > "$F"
chmod 600 "$F"
echo "fin dump $(date +%T)"; ls -l "$F" | awk '{print $1,$5,$9}'
echo "$F" > /tmp/d6-dump-path
docker compose exec -T postgres pg_restore -l < "$F" > /tmp/d6-list.txt
echo "entradas=$(grep -c -v '^;' /tmp/d6-list.txt) tablas=$(grep -c 'TABLE DATA' /tmp/d6-list.txt) of_chat_message=$(grep -c 'TABLE DATA public of_chat_message ' /tmp/d6-list.txt)"
docker tag "$(docker inspect -f '{{.Image}}' fanlink-app-1)" fanlink-app:pre-6a39b18
docker image inspect -f '{{.Id}} {{.RepoTags}}' fanlink-app:pre-6a39b18
