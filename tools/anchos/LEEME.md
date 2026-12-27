# Anchos (PNOA) y secciones transversales

Scripts que generan `v2/data/anchos_pnoa.json`, `v2/data/anchos_pnoa_det.json` y `v2/data/secciones/<matrícula>.json`.
Necesitan Python 3 con numpy, scipy, opencv-python (con contrib, por `cv2.ximgproc`), Pillow y, para LiDAR, `laspy[lazrs]`.
Las rutas de trabajo están al principio de cada script (`/tmp/ancho`, `/tmp/lidar`): ajústalas a tu equipo.

1. `driver.py`: recorre las carreteras en trozos de 3 km y lanza `anchos.py`. Descarga la ortofoto PNOA de máxima actualidad del WMS del IGN (`www.ign.es/wms-inspire/pnoa-ma`, 12,5 cm/píxel) y mide cada 5 m la calzada entre líneas de borde y el asfalto total. `lm.py` detecta las líneas blancas en la imagen.
2. `agg.py`: agrega en tramos de 25 m (mediana) y escribe los dos JSON de anchos.
3. Secciones:
   - `mdt_sec.py MAT salida.json`: provisional, con el MDT05 del IGN (`api-coverages.idee.es`). Da desmonte/terraplén y taludes aproximados.
   - `secciones.py MAT carpeta_laz salida.json`: con la nube de puntos PNOA-LiDAR (hojas LAZ de 2x2 km del CNIG, clase 2 suelo). Da además pendiente transversal, bermas y cunetas. Sustituye al anterior cuando se tengan las hojas.

4. `corregir.py v2/data`: control de coherencia final entre calzada y asfalto (se puede repetir). Actualiza anchos, secciones y tramos del mapa.

Todo es medición automática: valores orientativos, con su confianza y el motivo cuando no se puede medir.
