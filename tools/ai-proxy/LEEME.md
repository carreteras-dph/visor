# Intermediario del asistente de IA

El visor es una página estática: si la clave del servicio de IA estuviera dentro, cualquiera podría copiarla.
Este intermediario (`worker.js`) guarda la clave y reenvía las preguntas del visor al servicio de IA.

## Puesta en marcha (Cloudflare Workers, plan gratuito)

1. Crea una cuenta en Cloudflare y, en **Workers & Pages → Create → Worker**, pega el contenido de `worker.js`.
2. En **Settings → Variables and Secrets** añade:
   - `ANTHROPIC_API_KEY` (tipo *Secret*): la clave de la API (console.anthropic.com).
   - `ALLOWED_ORIGINS`: `https://carreteras-dph.github.io` (y la dirección definitiva del visor si cambia).
   - `ACCESS_CODE` (tipo *Secret*, recomendado): un código que darás al personal. Sin él, cualquiera que abra el visor público podría gastar consultas.
   - Opcional: `DAILY_LIMIT` (por defecto 300 consultas por IP y día) y `MODELS`.
3. Publica el Worker y copia su dirección (`https://….workers.dev`).
4. En `v2/ai-config.js` pon esa dirección en `proxy` y sube el cambio.
5. Cada usuario abre el asistente → **Ajustes** → introduce el código de acceso.

Recomendaciones:
- En la consola de Anthropic, fija un **límite de gasto mensual**.
- Sustituye `ALLOWED_ORIGINS` y el código si cambian el dominio o el personal.

Con la base de datos y el visor interno del plan de implantación, este intermediario pasa a ser parte del servidor de la Diputación: el acceso ya lo da el usuario corporativo y no hace falta código.

## Modo administrador (sin intermediario)

Si `proxy` está vacío, en **Ajustes** del asistente se puede poner una clave propia. Se guarda solo en ese navegador y va directamente al servicio de IA. Sirve para probar o hacer demostraciones; no para dar servicio al personal.

## Coste orientativo

Cada pregunta suele hacer entre 1 y 4 llamadas al modelo (una por cada consulta de datos). Con Claude Sonnet 5.5 (2 $ por millón de tokens de entrada, 10 $ por millón de salida) una pregunta normal cuesta del orden de 2 a 5 céntimos de euro; con Haiku 5.5, bastante menos.
