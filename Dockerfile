FROM mcr.microsoft.com/playwright:v1.64.0-jammy

WORKDIR /app
# La capa de apt (Chrome estable, Xvfb, cliente de Postgres) va antes de copiar
# el código: un cambio de código no la invalida y un --build normal no trae otro
# Chrome. Solo se rehace si cambia esta capa o la imagen base, o con --no-cache /
# --pull. Chrome no se fija a una versión (Google no mantiene las viejas en su
# repositorio); al arrancar, si cambia, el log dice «AVISO chrome-version=cambia».
# Xvfb + x11vnc + noVNC: Conectar/Reconectar en un VPS sin pantalla física.
# El puerto 5900 no se publica al host; noVNC queda en 127.0.0.1:6080 (compose).
# tzdata pregunta la zona en apt si no está en modo no interactivo.
ENV DEBIAN_FRONTEND=noninteractive
ENV TZ=Europe/Madrid
USER root
# postgresql-client-16 del repo PGDG: el cliente de jammy es 14 y no sirve para el Postgres 16 del compose.
RUN apt-get update \
    && apt-get install -y --no-install-recommends xvfb x11vnc novnc websockify tzdata wget gnupg ca-certificates \
    && wget -qO- https://www.postgresql.org/media/keys/ACCC4CF8.asc | gpg --dearmor -o /usr/share/keyrings/pgdg.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] http://apt.postgresql.org/pub/repos/apt jammy-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client-16 \
    && ln -fs /usr/share/zoneinfo/Europe/Madrid /etc/localtime \
    && if [ "$(dpkg --print-architecture)" = "amd64" ]; then \
         wget -qO- https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
         && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list \
         && apt-get update \
         && apt-get install -y --no-install-recommends google-chrome-stable; \
       fi \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ENV NITRO_PRESET=node-server
RUN npm run build
# Tras el build (npm ci y vite necesitan las devDependencies): el servidor corre en producción.
ENV NODE_ENV=production

ENV HOST=0.0.0.0
ENV PORT=8080
ENV DISPLAY=:99
# Google Chrome estable en x86. Playwright lo lanza con channel=chrome. El Mac no define esta variable.
ENV FANLINK_BROWSER_CHANNEL=chrome
# Chrome 24/7 de las cuentas conectadas. En el Mac no se define (queda apagado).
ENV FANLINK_BROWSER_SUPERVISOR=true
# Envío a OnlyFans apagado en la imagen. El .env/compose del servidor lo pone a true.
ENV FANLINK_ENABLE_SEND=false
VOLUME ["/app/data"]
# Política gestionada de Chrome: sin la barra «flag no admitido» de
# --disable-blink-features=AutomationControlled. No cambia el flag ni la huella.
COPY deploy/chrome-policies/fanlink.json /etc/opt/chrome/policies/managed/fanlink.json
RUN chmod 755 /etc/opt/chrome /etc/opt/chrome/policies /etc/opt/chrome/policies/managed \
    && chmod 644 /etc/opt/chrome/policies/managed/fanlink.json
COPY deploy/docker-entrypoint.sh /app/deploy/docker-entrypoint.sh
RUN chmod +x /app/deploy/docker-entrypoint.sh \
    && mkdir -p /app/data/profiles /app/data/sessions /app/data/proxies \
    && chown -R pwuser:pwuser /app/data \
    && chmod 700 /app/data/profiles /app/data/sessions /app/data/proxies
# El USER de la imagen no baja a pwuser aquí: un volumen Docker nuevo llega vacío y de root.
# El entrypoint (root) hace chown y entonces exec como pwuser (uid 1000, sandbox de Chrome).
# No se cambia el UA ni la huella de las sesiones.
CMD ["/app/deploy/docker-entrypoint.sh"]
