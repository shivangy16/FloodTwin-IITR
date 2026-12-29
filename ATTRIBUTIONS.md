# Data Sources & Attributions

## 1. Campus Footprints & Road Network
- **Source:** OpenStreetMap via Overpass Turbo (`data/iitr_zone.geojson` — 379 features covering IIT Roorkee's Central Academic Complex).
- **License:** Open Database License (ODbL 1.0) — © OpenStreetMap contributors.
- **Note:** Most building footprints do not include `height` or `building:levels` tags in OSM; extruded heights in the 3D viewer are estimated defaults and labeled as such.

## 2. Elevation Model (DEM)
- **Source:** Copernicus DEM GLO-30 (30 m Digital Surface Model, `EPSG:4326`, EGM2008 vertical datum).
- **Required Notice:** Produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.
- **Liability Disclaimer:** The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30. No endorsement by ESA, the EU, or Airbus is implied.
- **Modelling Caveat:** Because GLO-30 is a ~30 m Digital Surface Model (not a bare-earth lidar DTM), it cannot resolve sub-grid features such as road curbs, culverts, canopy-covered channels, or clogged storm drains.

## 3. Algorithms & References
- **Depression Filling:** Priority-Flood (Barnes, Lehman, & Mulla, 2014).
- **Surface Runoff:** Time-stepping 2D diffusive cellular automata with Manning-style resistance (`hydrology/ca_flood.py`) and deterministic D8 flow routing (`hydrology/d8_flow.py`).
- **Safety Disclaimer:** All flood depths and road/building statuses (e.g., `"Below Threshold"`) are exploratory simulation outputs and must **not** be used for safety, navigation, or operational emergency decisions.
