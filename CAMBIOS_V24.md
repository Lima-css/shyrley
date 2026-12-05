# SHYRLEY V24 - integración funcional

Base visual: SHYRLEY V21. Base funcional: LUCARIO V24.4.

Se transfirieron content.js, page-bridge.js, background.js, toa-capture.js, toa-listener.js y simulador.js; se conservó el bloque de construcción de interfaz SHYRLEY en content.js, styles.css, popup, iconos y recursos originales.

Se aislaron las claves `lucario_` y mensajes `LUCARIO_` con prefijos `shyrley_` y `SHYRLEY_` para reducir colisiones entre extensiones.

Validación: comprobación de sintaxis de JavaScript y manifiesto. La operación en Laraigo/TOA requiere pruebas en el entorno corporativo.
