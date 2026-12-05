# SHYRLEY V8 — Asistente de gestión de tickets

Extensión para Chrome/Edge que integra atención de tickets, respuestas basadas en submotivos y evidencias, plantillas de gestión, códigos de autorización y cierre manual o temporizado.

## Instalación

1. Extraer el archivo ZIP.
2. Abrir `chrome://extensions` o `edge://extensions` y activar el modo desarrollador.
3. Elegir **Cargar descomprimida** y seleccionar la carpeta `SHYRLEY_V8`.
4. Abrir Laraigo y configurar el nombre del asesor. El código de asesor inicial es `E760465` (editable).

## Funciones principales

- Escaneo de tickets y respuestas automáticas del técnico según el submotivo.
- Plantillas por combinación de Servicio + Submotivo, con editor integrado.
- Derivación PEXT FTTH: completar Técnico, Contrata, RPC TEC disponible y OBS según el tipo de derivación.
- Reenvío de señal: autorización con SN/MAC, motivo, secuencia diaria y opción de anular.
- Numeración de códigos por fecha de Perú, reinicio y ajuste manual del contador.
- Envío y copia de plantilla, temporizador de 3 minutos y cierre.
- Simulador avanzado en `simulador.html` para pruebas sin tickets reales.

El panel utiliza el botón **Pausar/Auto-atender** para indicar el estado; no muestra la etiqueta redundante «Vigilando».

## Documentación

- `docs/COMPARACION_FUNCIONES.md`: auditoría funcional y diferencias pendientes.
- `docs/SIMULADOR.md`: guía del simulador.

## Seguridad y compatibilidad

No usar junto con otra extensión que responda o cierre los mismos tickets. Prueba el funcionamiento completo en el simulador antes de habilitarlo en un entorno real. La consulta automatizada de Oracle TOA no está incluida.
