# AGENTS.md — instrucciones para Codex

## Contexto del proyecto
Extensión SHYRLEY V8 para Laraigo en Chrome/Edge, con plantillas, códigos de autorización, cierre y simulador.

## Reglas de trabajo
- Antes de editar, revisar este archivo, el README (si existe), el estado de Git, los commits recientes relevantes y solo los archivos relacionados con la tarea.
- No leer todo el repositorio de manera indiscriminada. Ampliar el alcance únicamente si hay dependencias necesarias.
- Realizar cambios mínimos y localizados. No reescribir, eliminar ni renombrar funcionalidades ajenas a la solicitud.
- Mantener la compatibilidad con el comportamiento existente y evitar regresiones; no incluir refactors no solicitados.
- No suponer que un comportamiento documentado ya está implementado: comprobar el código actual.
- Ejecutar las comprobaciones disponibles que correspondan al cambio. Si no pueden ejecutarse, declararlo expresamente.
- No exponer secretos, credenciales, tokens, datos personales ni contenido de producción en logs o commits.
- No realizar push, despliegues ni cambios destructivos adicionales sin que la tarea lo requiera claramente.

## Consideraciones específicas
- Respetar reglas por Servicio + Submotivo, contador diario de códigos y lógica de envío/cierre; ejecutar pruebas en simulador.html antes de dar por validada una modificación.

## Entrega y continuidad
- Informar archivos cambiados, motivo, pruebas ejecutadas, resultados y riesgos pendientes.
- Cuando se solicite transferir a otro chat o tarea de Codex, producir un resumen técnico breve: objetivo, archivos modificados, decisiones, cambios confirmados en Git y siguiente paso concreto.
- Usar el código en la rama actual como fuente de verdad; el historial de conversación y los resúmenes solo aportan contexto.
