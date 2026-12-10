# Shyrley 4.3.0 · versión de prueba

- Se conserva el tema rosa/blanco, el panel compacto y el botón «un momento».
- Códigos, EMTA y SAC aparecen en una fila. El perfil editable queda dentro de Códigos.
- Solo plantilla y Autocompletado usan la gestión detectada. La selección manual aparece si faltan datos.
- En Cambio de plan puedes quitar/reponer las secciones de retiro e instalación sin perder su borrador.
- Equipos previstos de TOA se muestran automáticamente en una línea solo para Instalación o Migración. Preparar filas no sobrescribe ni asigna series.
- El escáner lee imágenes en el navegador. No copia fotos a un servicio remoto ni envía mensajes.
- Para SAC, configura una vez la dirección web autorizada en su panel. La dirección queda guardada localmente; no está incluida en el repositorio. Mantén tu pestaña SAC iniciada. El panel es arrastrable y de solo lectura.

## Prueba local

Abre `simulador.html`, crea un ticket ficticio y prueba Códigos, EMTA, SAC y ambas modalidades. Para OCR inicia desde esta carpeta `py -m http.server 8765 --bind 127.0.0.1` y abre `http://127.0.0.1:8765/simulador.html`. No se comunica con Laraigo, TOA ni SAC reales. La potencia de la simulación no sustituye una sesión de prueba en Edge.

Para una prueba autorizada de la extensión, carga esta carpeta desde `edge://extensions`; desactiva la versión anterior para evitar respuestas dobles.
