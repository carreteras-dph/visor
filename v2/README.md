# Visor v2 · Red de Carreteras y Caminos DPH

Nueva versión del visor, con un aspecto inspirado en OpenRailwayMap y pensada para móvil y escritorio.

## Publicar

Copia la carpeta `v2/` (y `tools/`) a la raíz del repositorio `carreteras-dph/visor` y haz *push*.
El visor quedará en `https://carreteras-dph.github.io/visor/v2/`. El visor antiguo sigue funcionando en la raíz.
Cuando quieras que v2 sea el principal, mueve el contenido de `v2/` a la raíz.
Los enlaces antiguos (`#9/37.5050/-6.8224`) siguen valiendo.

## Actualizar los datos

Cuando vuelvas a exportar las capas desde QGIS con qgis2web (carpeta `data/*.js`), regenera los datos ligeros:

```
python3 tools/build_v2_data.py
```

El script crea `v2/data/*.json`: coordenadas a 6 decimales, ejes simplificados a 1 m y campos renombrados.
Pasa de ~37 MB a ~3 MB. Al abrir el visor solo se descargan ~0,9 MB; el resto de capas se carga al usarlas.

## Qué incluye

- **Estilos** (botones de la barra superior): Red viaria · Conservación · Pavimento · Anchura · Tráfico (IMD) · Tráfico pesado · Limitaciones.
  La leyenda muestra los km de cada clase.
- **Ficha de carretera** al pulsar una vía: el PK en el punto pulsado (calculado sobre el eje con INI/FIN), y en ese PK
  el pavimento, la anchura, la IMD, la IMD de pesados y la categoría de tráfico pesado.
  También muestra las limitaciones de la carretera, sus estaciones de aforo y las coordenadas WGS84 y ETRS89 UTM 29N.
  Incluye enlaces a Street View y Google Maps.
- **Punto cualquiera**: coordenadas, término municipal y carretera provincial más cercana con su PK.
- **Buscador**: matrícula (`hu3101`), PK (`HU-3101 2+500`), municipio o núcleo, coordenadas (`37.25, -6.95` o UTM `684622 4131487`).
  También busca lugares de OpenStreetMap (Photon).
- **Capas**: 12 mapas base (OSM, CARTO, PNOA, IGN, MTN, IDEAndalucía, vuelos históricos), con fondo en gris opcional y opacidad.
  Capas vectoriales y los servicios WMS del visor anterior (REDIAM, hidrografía, Catastro, DPMT).
- Rótulos de matrícula sin solapes, PK cada km (zoom ≥ 13) y cada 100 m (zoom ≥ 16), medición de distancias y ubicación GPS.
- La URL guarda la vista y el estilo: `#13/37.31/-6.92/imd`.

## Fuente CCRIGE

Las matrículas usan la fuente CCRIGE. Copia el archivo en `v2/fonts/` con el nombre `CCRIGE.woff2`, `CCRIGE.ttf` u `CCRIGE.otf`.
Si la fuente está instalada en el equipo, se usa sin el archivo. Si no, se ve Arial Narrow.

## Botones laterales

- **XY**: activa o desactiva que al pulsar el mapa se muestren las coordenadas. Por defecto está desactivado.
- **(i) Consultar WMS**: con el botón activo, al pulsar el mapa se consulta qué hay en ese punto en los WMS encendidos (GetFeatureInfo).
- En **Capas → Servicios WMS**, el botón (i) de cada servicio muestra organismo, capa, URL, leyenda y enlace a GetCapabilities.
- Los WMS del Ministerio (DPMT, DPH) se han pasado a su nuevo servidor `gis.miteco.gob.es/geoserver`, porque el antiguo `wms.mapama.gob.es` da error interno.
  Se han añadido DPH deslindado, zona de flujo preferente y servidumbre de protección de costas.
  La consulta de información (botón i) de estos servicios puede fallar desde el navegador mientras el Ministerio no corrija una cabecera CORS duplicada; en ese caso el visor ofrece abrir la consulta en una ventana aparte.

## Herramientas (botón del maletín, o desde la ficha de una carretera)

- **Serie de planos**: planta a escala (1:500 a 1:25.000) de toda una carretera o de un tramo de PK, en A4, A3, A2 o A1 apaisado.
  - Orientación **"Norte arriba"** o **"Según la carretera"**. En el segundo caso cada hoja se gira según la dirección del tramo, de modo que caben más metros por hoja y salen menos hojas. Por ejemplo, HU-3110 a 1:2000 en A3 sale en 12 hojas, frente a 25 con norte arriba.
  - Fondo: ortofoto PNOA, mapa base IGN, MTN o sin fondo (WMS del IGN en ETRS89 UTM 29N).
  - Opciones: solape entre hojas, PK cada 100 m, contexto (otras carreteras, caminos, núcleos y términos) y hoja índice.
  - **Perfil longitudinal en cada hoja**: la parte baja de la hoja lleva la banda del perfil, con su guitarra de PK y cotas, y las pendientes.
  - Se imprime con el diálogo del navegador. Elige **"Guardar como PDF"**, márgenes **"Ninguno"** y **"Gráficos de fondo"** activado.
- **Perfil longitudinal**:
  - Cotas del terreno a lo largo del eje, con cota máxima y mínima, subida y bajada, pendiente máxima y los tramos que superan la pendiente indicada.
  - Al pasar el ratón por el gráfico se marca el punto en el mapa.
  - Exporta a CSV con PK, cota y X/Y UTM. Con "A los planos" se pasa a la serie de planos con el perfil incluido.
  - El terreno es **orientativo**: teselas Terrarium (SRTM/EU-DEM, gratuitas). Para un proyecto hay que usar el MDT05 o MDT02 del IGN (constante `TERRAIN_SRC` en `tools.js`).
- **Mediciones**:
  - Entre dos PK (escritos o elegidos en el mapa), calcula la longitud, la superficie y la anchura media a partir del inventario de anchura. También se puede usar una anchura fija.
  - Muestra el reparto del inventario del tramo.
  - El catálogo de partidas se puede editar: activar o desactivar partidas, cambiar precios, espesores y dotaciones. El catálogo se guarda en ese navegador.
  - Calcula el PEM, GG + BI y el IVA.
  - Exporta a **BC3 (FIEBDC-3, abre en Presto/Arquímedes)** y a CSV, o se imprime. **Los precios son de ejemplo**: hay que poner los del cuadro de precios de la Diputación (`BASE_CAT` en `tools.js`).
## Asistente de IA (botón de la estrella)

Responde preguntas sobre la red en lenguaje natural y muestra en el mapa lo que encuentra:
- "¿Qué tramos tienen más de 2.000 vehículos al día?", "¿hay puentes limitados a menos de 20 t?"
- "Llévame al PK 12+300 de la HU-4103", "¿qué carreteras pasan por Aracena?"
- "km de red por zona de conservación", "perfil longitudinal de la HU-3110", "saca los planos de la HU-5101 a 1:2000"
- "activa las zonas inundables"

Cómo funciona: el modelo de IA no recibe los datos; recibe funciones del visor (`ai.js`: buscar, ficha de carretera, consultar PK, filtrar tramos, estadísticas, red por municipio, punto más cercano, mostrar en el mapa, cambiar tema, capas WMS, perfil y herramientas). Cada cifra de la respuesta sale de una de esas consultas, y en la conversación se ve qué consultas ha hecho.

Conexión (`ai-config.js`):
- **Con intermediario (recomendado):** pon en `proxy` la dirección del Worker de `tools/ai-proxy` (instrucciones en su `LEEME.md`). La clave del servicio de IA queda fuera del navegador; el personal entra con un código de acceso.
- **Modo administrador:** sin `proxy`, en Ajustes del asistente puedes poner tu propia clave de la API de Anthropic. Se guarda solo en ese navegador. Solo para pruebas y demostraciones.

Las respuestas llevan el aviso de que las genera una IA (obligación de transparencia del Reglamento europeo de IA).

El editor de capas (modo administrador) queda para una versión posterior: no está incluido en esta.

## Revisar

- Significado de los códigos de pavimento `A` y `R` (en `app.js`, constante `CLS.pav`). He puesto "Aglomerado" y "Riego".
- Rangos de IMDp de las categorías T2–T42 (`CLS.cat`), según la Norma 6.1-IC.
- Se ha quitado la capa "Google Satellite" (sus condiciones de uso no permiten las teselas directas). La ortofoto PNOA la sustituye.
