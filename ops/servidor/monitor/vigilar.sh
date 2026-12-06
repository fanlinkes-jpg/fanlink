#!/bin/bash
# Vigilancia solo lectura de las 3 cuentas: estado y logs saneados. Termina cuando las 3 llevan 15 min conectadas o a los 120 min.
OUT=/workspace/despliegue-notas/vigilancia
declare -A SINCE
START=$(date +%s)
while :; do
  NOW=$(date +%s)
  ssh fanlink-crm-1 'cd /opt/fanlink && docker compose exec -T app node -e "const a=require(\"/app/data/accounts.json\");const l=Array.isArray(a)?a:(a.accounts||Object.values(a));for(const x of l)console.log([x.label,x.status,x.connection,x.identityState,x.identityHandle||\"-\",x.loginInProgress].join(\"|\"))"' > $OUT/estado.tmp 2>/dev/null && { echo "== $(date +%T)"; cat $OUT/estado.tmp; } >> $OUT/estados.log
  DONE=0
  while IFS='|' read -r lab st con ids h lip; do
    if [ "$ids" != "unavailable" ] && [ "$con" != "login_required" ] && [ -n "$ids" ]; then
      [ -z "${SINCE[$lab]}" ] && SINCE[$lab]=$NOW && echo "$(date +%T) CONECTADA $lab ($st/$con/$ids)" >> $OUT/eventos.log
      [ $((NOW-${SINCE[$lab]})) -ge 900 ] && DONE=$((DONE+1))
    elif [ -n "${SINCE[$lab]}" ]; then
      echo "$(date +%T) CAIDA $lab ($st/$con/$ids)" >> $OUT/eventos.log; unset SINCE[$lab]
    fi
  done < $OUT/estado.tmp
  [ $DONE -ge 3 ] && break
  [ $((NOW-START)) -ge 7200 ] && echo "$(date +%T) TIMEOUT" >> $OUT/eventos.log && break
  sleep 30
done
ssh fanlink-crm-1 "cd /opt/fanlink && docker compose logs -t --since $(( ($(date +%s)-START)/60 + 2 ))m app 2>&1" | grep -E "5338df3b|vtdcoi5|7816f9e7|3zk7kbr|0f6a9e4f|u1fpdnp|viewport=|ventana=|salida=|status=401" | grep -viE "cookie=|token=|auth=|password|x-bc" | cut -c1-260 > $OUT/logs.txt
grep -oE "(7816f9e7|5338df3b|0f6a9e4f|3zk7kbr|vtdcoi5|u1fpdnp)|viewport=[^ ]*|ventana=[^ ]*|salida=[a-z]*|status=401|proxy=fallo" $OUT/logs.txt | paste -sd' ' | tr ' ' '\n' | sort | uniq -c > $OUT/resumen.txt
echo FIN
