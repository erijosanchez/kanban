# Pista

Tablero Kanban en tiempo real para seguir el desarrollo de las apps del equipo. El diseño aprobado está en [docs/diseno.html](docs/diseno.html).

**Estado:**
- **Fase 1:** login con invitaciones, tableros y columnas configurables, tarjetas con tipo, prioridad, etiquetas, solicitante y responsable, y arrastrar y soltar en vivo con presencia.
- **Fase 2:** checklist, comentarios con @menciones, observadores, bloqueo con motivo, historial de actividad, tiempos esperados (días hábiles, prioridad, feriados), notificaciones en vivo y respaldo diario automático.
- **Fase 3:** vista móvil (pestañas por columna y "Mover a…"), filtros por responsable y etiqueta que se recuerdan, atajos de teclado para moverse y mover tarjetas, métricas (WIP, throughput, lead y cycle time, terminadas por semana, dónde esperan las tarjetas) y plantillas de tablero.

## Requisitos

- Node.js 24 o superior (usa el SQLite incluido en Node, sin compilar nada)
- Docker, solo para desplegar

## Desarrollo

```bash
npm install
npm run dev          # API en :3000 + interfaz en http://localhost:5173
```

La primera vez que abras la app te pide crear la cuenta de administrador. Los datos se guardan en `data/pista.db`.

Para probar la versión compilada como en producción:

```bash
npm run build && npm start   # http://localhost:3000
```

## Pruebas

```bash
npm test             # servidor + lógica del cliente (Vitest)
npm run test:e2e     # navegador real con Playwright (compila primero)
npm run test:all     # todo
```

La primera vez, instala el navegador de pruebas con `npx playwright install chromium`.

> **Windows:** ejecuta las pruebas desde PowerShell o CMD con la ruta en mayúscula (`C:\...`). En Git Bash la unidad aparece como `c:` y Vitest carga dos copias de sí mismo ("failed to find the runner").

Qué cubren:

| Suite | Cubre |
|---|---|
| `tests/server/auth` | Contraseñas, configuración inicial, login/logout, límite de intentos, protección CSRF, invitaciones, roles, desactivar usuarios |
| `tests/server/boards` | Tableros, columnas (crear, renombrar, reordenar, límites, quitar moviendo tarjetas), tipos, etiquetas, miembros y permisos |
| `tests/server/cards` | Crear, editar, mover, reordenar y eliminar tarjetas; validaciones; límite WIP en modo bloquear y avisar |
| `tests/server/realtime` | WebSocket: autenticación, origen, salas por tablero, presencia, quién arrastra qué, reconexión con eventos perdidos, expulsión al quitar acceso |
| `tests/server/phase2` | Migraciones, calendario, bloqueo, historial, checklist, comentarios y menciones, observadores, notificaciones, alertas de tiempo, respaldos |
| `tests/server/phase3` | Plantillas, métricas (WIP, throughput, lead/cycle time, semanas, espera por columna), servir la app tras recompilar |
| `tests/web` | Estado del tablero en el cliente, cálculo de días hábiles y tiempos, textos de notificaciones e historial, menciones |
| `tests/e2e` | Flujos completos en Chromium: login, invitación, tablero, tarjetas, arrastrar, filtros, teclado, dos personas en vivo, reconexión, lector, configuración, WIP, celular, comentarios y menciones en vivo, checklist, bloqueo, historial, tiempos, calendario, atajos, "Mover a…", filtros, métricas, plantillas, pestañas en el celular |

## Uso rápido

| Atajo | Acción |
|---|---|
| `N` | Nueva tarjeta |
| `/` | Buscar |
| `?` | Ver los atajos |
| `↑ ↓ ← →` | Moverse entre tarjetas (`Enter` la abre) |
| `Shift + ← →` | Mover la tarjeta a la columna anterior o siguiente |
| `Shift + ↑ ↓` | Subir o bajar la tarjeta en su columna |

**Métricas** (botón "Métricas" en cada tablero):
- *Lead time:* de creada a terminada.
- *Cycle time:* desde la primera vez que entró a una columna que "cuenta como En trabajo" hasta terminada.

Ambas se miden en días calendario, sobre las tarjetas terminadas en los últimos 90 días. "Terminada" es estar en una columna que cuenta como "Terminado"; esto se define en Configurar → Columnas.

## Despliegue en un VPS

1. Apunta tu dominio (registro A) a la IP del VPS.
2. En el VPS, con Docker instalado:

   ```bash
   git clone <repo> pista && cd pista
   DOMAIN=pista.tudominio.com docker compose up -d --build
   ```

3. Abre `https://pista.tudominio.com` y crea la cuenta de administrador.

Caddy obtiene y renueva el certificado HTTPS solo. La base de datos vive en el volumen `pista-data`.

Para actualizar:

```bash
git pull && DOMAIN=pista.tudominio.com docker compose up -d --build
```

**Respaldos:** cada día, a partir de `BACKUP_HOUR`, se guarda una copia en `./backups/pista-AAAA-MM-DD.db` y se conservan las últimas `BACKUP_KEEP`. Para restaurar, detén la app y copia el respaldo como `pista.db` dentro del volumen `pista-data`.

### Copia fuera del VPS (recomendado)

1. En tu PC, instala [rclone](https://rclone.org) y crea dos remotos con `rclone config`: uno de almacenamiento (Backblaze B2, S3, Google Drive…) y encima uno de tipo `crypt` llamado **`pista-cifrado`**. Así los respaldos viajan cifrados.
2. Copia el `rclone.conf` generado junto al `docker-compose.yml` del VPS.
3. Activa el servicio: `DOMAIN=pista.tudominio.com docker compose --profile offsite up -d`. Cada 6 horas sube los respaldos nuevos.

**Respaldo manual:**

```bash
docker compose exec app node -e "new (require('node:sqlite').DatabaseSync)('/data/pista.db').exec(\"VACUUM INTO '/data/respaldo.db'\")"
docker compose cp app:/data/respaldo.db ./respaldo-$(date +%F).db
```

### Variables de entorno

| Variable | Por defecto | Uso |
|---|---|---|
| `PORT` | `3000` | Puerto HTTP |
| `DB_PATH` | `data/pista.db` | Archivo SQLite |
| `NODE_ENV` | — | `production` activa cookies seguras |
| `COOKIE_SECURE` | según `NODE_ENV` | `true` = cookies solo por HTTPS |
| `TRUST_PROXY` | `false` | `true` detrás de Caddy, para ver la IP real en el límite de intentos |
| `TIME_ZONE` | `America/Lima` | Zona horaria del equipo: días hábiles, horario de alertas y fecha de respaldos |
| `BACKUP_DIR` | `data/backups` | Carpeta de respaldos (`off` los desactiva) |
| `BACKUP_HOUR` | `3` | Hora local desde la que se hace el respaldo del día |
| `BACKUP_KEEP` | `30` | Cuántos respaldos diarios conservar |
| `SCHEDULER` | — | `off` desactiva alertas automáticas y respaldos |
| `LOGIN_MAX_ATTEMPTS` | `10` | Intentos de login por IP cada 15 minutos |
| `LOG_LEVEL` | `info` en producción | `warn`, `info`, `debug` |

## Arquitectura

- **Servidor** ([server/](server/)): Fastify, con [service.js](server/service.js) para toda la lógica y los permisos, [realtime.js](server/realtime.js) para las salas WebSocket y la presencia, y [db.js](server/db.js) para el esquema SQLite.
- **Cliente** ([web/src/](web/src/)): Preact y SortableJS. La lógica pura del tablero está en [board-state.js](web/src/lib/board-state.js); [socket.js](web/src/lib/socket.js) reconecta solo y recupera los eventos perdidos.
- **Tiempo real:** cada cambio se guarda en una transacción, se registra en `activity` con un número de secuencia y se envía a todos los que tienen el tablero abierto. Al moverla, la tarjeta cambia en tu pantalla al instante; si el servidor rechaza el cambio, vuelve a su lugar con un aviso.
- **Tiempos** ([shared/sla.js](shared/sla.js)): el mismo cálculo corre en el navegador (colores de las tarjetas) y en el servidor (alertas), así nunca se contradicen. Las alertas "por vencer" y "atrasada" se revisan cada 15 minutos entre 8:00 y 19:00, en días laborables de cada tablero, y no se repiten gracias a una clave única por alerta.
- **Migraciones:** la base guarda su versión en `PRAGMA user_version` y se actualiza sola al arrancar.
- **Orden de tarjetas:** índices fraccionarios, así que mover una tarjeta actualiza una sola fila.

### Diferencias con el documento de diseño

- SQLite incluido en Node (`node:sqlite`) en lugar de `better-sqlite3`: no hay que compilar nada y la app queda más liviana.
- Contraseñas con `scrypt`, incluido en Node, en lugar de Argon2 (que requiere un módulo nativo).
- Los cambios se envían por la API REST y el WebSocket solo distribuye eventos y presencia. Así es más simple de asegurar y probar, y la velocidad es la misma.
