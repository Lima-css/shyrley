# SHYRLEY V24 — aislamiento de Autoreply (4.2.1)

- Se reemplazaron los IDs y clases `laraigo-copilot-*`, `laraigo-disabled-pill` y `lc-*` de SHYRLEY por `shyrley-copilot-*`, `shyrley-disabled-pill` y `sy-*`. Autoreply no se modifica.
- La inicialización de SHYRLEY solo puede quitar su propio panel, nunca el de Autoreply.
- Los indicadores globales del bridge y del content de SHYRLEY se renombraron a `__shyrley*`. Las comunicaciones `SHYRLEY_CONTENT/SHYRLEY_BRIDGE`, el almacenamiento propio y TOA se mantienen.
- Si Autoreply aparece activo en la misma página, el escáner automático de SHYRLEY se pausa para prevenir saludos/respuestas duplicadas. Siguen disponibles su panel y funciones manuales. Para usar el escáner de SHYRLEY, pausa/desactiva Autoreply primero.
- No se ha probado la ejecución real con credenciales Laraigo/TOA; sí se revisa sintaxis JS y los espacios de nombres.

## Instalación

Extrae ZIP, carga la carpeta `SHYRLEY_V24` con `edge://extensions` > Modo de desarrollador > Cargar descomprimida; deshabilita la versión anterior de SHYRLEY antes de habilitar esta. Puedes mantener Autoreply.
