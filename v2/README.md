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

- **Estilos** (botones de la barra superior): Red viaria · Conservación · Pavimento · Anchura · Calzada medida · Asfalto medido · Tráfico (IMD) · Tráfico pesado · Limitaciones.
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

## Anchos medidos en la ortofoto (PNOA)

- Calculados para las 111 carreteras con la ortofoto PNOA de máxima actualidad del IGN, con una sección cada 5 m. En cada sección se miden:
  - **Calzada**: distancia entre las líneas blancas de borde. Se detectan en la imagen completa y se mide perpendicular a ellas, no al eje de la capa.
  - **Asfalto total**: hasta el borde del pavimento, buscado hacia fuera desde cada línea (o desde el centro si no hay líneas).
- Se guardan agregados en tramos de 25 m (mediana de las secciones): `data/anchos_pnoa_det.json` (valores por PK) y `data/anchos_pnoa.json` (tramos homogéneos para los estilos «Calzada medida» y «Asfalto medido»).
- No se mide bajo arbolado, con sombras fuertes, en cruces y en travesías sin línea de borde. Esos huecos se **estiman** cuando se puede (interpolando huecos de hasta 150 m entre tramos medidos parecidos, o con el ancho típico de la carretera bajo arbolado) y se marcan como estimados; en cruces y travesías no se estima y salen en gris como «Sin medida», con el motivo. Resultado en las 111 carreteras (811 km): calzada medida en el 88,7 % y estimada en el 5,0 %; asfalto medido en el 82,0 % y estimado en el 6,7 %.
- **Control de coherencia** (`tools/anchos/corregir.py`): el asfalto nunca puede ser más estrecho que la calzada. Donde pasaba, se ha descartado el valor estimado (342 tramos y 426 secciones). Si el asfalto supera a la calzada en más de 3 m, el tramo se marca como «dudoso, revisar» (216 tramos y 271 secciones).
- Se usan en la ficha de la carretera, en la herramienta **Anchos y secciones**, en las **mediciones** (superficie con el asfalto medido tramo a tramo; donde no hay medida, la anchura del inventario) y en el asistente.
- Para recalcular con un vuelo PNOA nuevo: `tools/anchos/driver.py` (descarga la ortofoto del WMS del IGN y mide) y `tools/anchos/agg.py` (agrega y escribe los JSON). Al final, `tools/anchos/corregir.py v2/data`.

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
  - Cotas de la **nube de puntos PNOA-LiDAR 2020-21** (suelo), una cada 20 m sobre el eje, tomadas de `data/secciones/`. Los huecos sin puntos de suelo se completan con el MDT05, encajado en sus extremos. Si la carretera tiene poco LiDAR, todo el perfil sale del MDT.
  - Cotas del **MDT05 del IGN** (PNOA-LiDAR, malla de 5 m; MDT25 en tramos de más de 30 km), descargadas al momento de la API de coberturas del IDEE (`api-coverages.idee.es`, peticiones `subset=x(..),y(..)` en ETRS89 UTM 30). Si ese servicio no responde, se usa Terrarium (SRTM/EU-DEM, orientativo), el perfil lo avisa en naranja y el enlace «¿Por qué?» muestra el motivo exacto (error HTTP, tiempo agotado o bloqueo CORS). La fuente usada figura en el perfil, en el CSV y en la banda del perfil de los planos.
- **Anchos y secciones**:
  - Gráfico de calzada y asfalto medidos a lo largo de toda la carretera; al pulsar en él se va a ese PK. Exporta a CSV.
  - **Secciones transversales** cada 20 m en `data/secciones/<matrícula>.json`, calculadas con la **nube de puntos PNOA-LiDAR 2020-21 de Andalucía** (clase suelo, unos 3,7 puntos/m²), descargada del repositorio abierto de la REDIAM (Junta de Andalucía): perfil del terreno, calzada y asfalto, pendiente transversal de cada lado, bermas, cunetas (ancho × profundidad), taludes de desmonte o terraplén (H:V y altura) y tipo de sección.
  - El 80 % de las secciones (32.500 de 40.600) salen del LiDAR. En el resto (arbolado muy denso, puentes, obras) no hay suficientes puntos de suelo: la sección sale del MDT05 y el visor la sustituye al abrirla por el **MDT02 del IGN** (malla de 2 m), consultado punto a punto a su servicio WMS.
  - **Sección tipo** de cada tramo homogéneo (tramos con el mismo tipo de sección de 100 m o más), descrita con los valores medianos.
- **Perfil libre (nube de puntos)**: perfil del terreno por cualquier alineación (dibujada, transversal a una carretera, a lo largo de ella o por coordenadas).
  - Fuentes: fichero propio (LAS, LAZ, XYZ/CSV o malla ASC), LiDAR incluido en el visor, MDT02 y MDT05 del IGN. El fichero se lee en el equipo y no se sube a ningún sitio.
  - Con nube de puntos, cada cota sale de un plano ajustado a los puntos de suelo cercanos, descartando atípicos. Los huecos se marcan como interpolados y se indica la dispersión de los puntos.
  - Exporta a CSV y a DXF (polilínea 3D en ETRS89 UTM 29N y alzado).
  - Código en `perfiles.js` y `perfiles-worker.js`; el descompresor LAZ (`lib/`) es laz-perf, licencia Apache-2.0.
- **Mediciones**:
  - **Superficie a la que se aplica**: planta del tramo con el ancho usado en cada punto, secciones a escala (más estrecha, típica, más ancha y la que se elija en la planta) y la superficie dibujada en el mapa con su ancho real. Se puede aplicar el asfalto o la calzada tramo a tramo, el inventario, o fijar el ancho de una sección. Las figuras salen también al imprimir.
  - Entre dos PK (escritos o elegidos en el mapa), calcula la longitud, la superficie y la anchura media a partir del inventario de anchura. También se puede usar una anchura fija.
  - Precios de la **Orden Circular 4/2026, de 10 de diciembre** (Base de precios ordinarios de la DGC, Anexo 5), que deroga la OC 4/2023. Los 1.867 precios están en `data/oc4_2026.json`, extraídos del PDF oficial con `tools/extraer_oc4_2026.py` y comprobados uno a uno (en todos cuadra la suma de la partida más el 6 % de costes indirectos con el total). Son precios ordinarios: la orden no exime de justificar las unidades determinantes o complejas. La base anterior sigue en `data/oc4_2023.json`, sin uso.
  - Partidas tipo de refuerzo de firme: fresado (m²·cm), riego de adherencia (t de emulsión), MBC AC16 SURF S y AC22 BIN S (t, sin betún ni polvo mineral), betún 50/70 y polvo mineral (% sobre la mezcla), doble tratamiento superficial y marca vial acrílica de 10 cm. Espesores, densidades, dotaciones y porcentajes se editan en la propia tabla.
  - Buscador para añadir cualquier otra partida de la OC por código o texto, con medición por L, 2·L, S, S × espesor o manual.
  - Coeficiente de actualización de precios (son de diciembre de 2026) y precios editables; los cambios se recuerdan en ese navegador.
  - Calcula PEM, GG 13 % + BI 6 % e IVA. Exporta a **BC3** (Presto/Arquímedes, con la descripción larga de cada partida) y a CSV, o se imprime.

## Asistente (botón «Asistente» junto al buscador)

Responde preguntas sobre la red **solo con los datos del visor** y muestra en el mapa lo que encuentra. Cada respuesta indica qué consulta ha hecho y de qué capa sale.

Ejemplos de lo que entiende:
- Ficha: "HU-3110", "recorrido de la HU-5101", "tráfico de la HU-3105" (y luego "¿y sus limitaciones?").
- PK: "PK 12+300 de la HU-4103", "hu4103 pk 12,3".
- Filtros: "IMD mayor de 2000", "más de 100 pesados", "categoría T2", "carreteras estrechas", "firme de riego", "puentes de menos de 20 t", "zona norte".
- Totales y repartos: "km de red", "por zona", "por pavimento", "por municipio", "la más larga", "las 5 con más tráfico".
- Municipios y núcleos: "carreteras de Aracena", "carretera de El Rocío".
- Coordenadas: "37.25, -6.95" o "684622 4131487".
- Mapa: "colorea por IMD", "activa catastro", "quita la red natura".
- Herramientas: "perfil de la HU-3110", "planos de la HU-5101 a 1:2000", "medición de la HU-3101 del 2+000 al 4+500".
- Con la IA de Chrome, además: "compara la HU-3105 y la HU-3110", "¿cuál es la provincial que más camiones soporta?".
- "¿Qué puedes hacer?" muestra la lista completa.

Motores (Ajustes del asistente):
- **Automático (por defecto).**
  - Las preguntas habituales las resuelve un intérprete de reglas fijas, al instante y en cualquier dispositivo, con respuestas de plantilla.
  - Si la pregunta no encaja en las reglas, o pide comparar, explicar, resumir o recomendar ("compara la HU-3105 y la HU-3110", "¿qué carretera reforzarías primero?"), y el navegador es un Chrome de ordenador con la IA integrada (Gemini Nano), esa IA trabaja en el propio equipo: encadena hasta 3 consultas y redacta la respuesta en lenguaje natural.
  - Antes de mostrar la redacción, el visor comprueba que cada cifra y cada matrícula del texto estén en los datos consultados. Si alguna no cuadra, descarta la redacción y muestra los datos tal cual. Debajo de cada respuesta redactada se pueden desplegar los "Datos consultados".
  - Gratis y sin enviar nada fuera del equipo. La primera vez Chrome descarga el modelo.
  - Límite: la comprobación garantiza las cifras, no el razonamiento. Una conclusión ("es la más larga") puede estar mal aunque los números sean correctos; por eso se muestran los datos debajo.
- **Solo modo básico.** Reglas fijas, sin IA.
- **Claude (opcional).** Con clave propia o con el intermediario de `tools/ai-proxy`. Más capaz en preguntas complejas; tiene coste por consulta.

Las reglas están en `ai.js` (funciones `entities` y `parse`); las respuestas, en `answer`. Si el personal hace preguntas que no entiende, se pueden añadir reglas.

Nota sobre los datos de tráfico: la capa de tráfico trae algunos tramos repetidos con dos campañas de aforo (14 tramos, por ejemplo HU-3110 PK 0+000–2+500 con 5.858 y 6.506 veh/día). El visor y el asistente usan el dato más reciente y el asistente muestra también el anterior.

El editor de capas (modo administrador) queda para una versión posterior: no está incluido en esta.

## Revisar

- Significado de los códigos de pavimento `A` y `R` (en `app.js`, constante `CLS.pav`). He puesto "Aglomerado" y "Riego".
- Rangos de IMDp de las categorías T2–T42 (`CLS.cat`), según la Norma 6.1-IC.
- Se ha quitado la capa "Google Satellite" (sus condiciones de uso no permiten las teselas directas). La ortofoto PNOA la sustituye.
