# Third-Party Software & Open Data Licenses

The application code (`index.html`, `styles/`, `src/`) is licensed under the MIT License (`LICENSE`).
Third-party software libraries (`vendor/`) and geospatial map datasets (`data/`) keep their own licenses listed below.

---

## 1. Three.js (r170) — `vendor/three/`

The MIT License

Copyright © 2010-2024 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

Source: https://threejs.org/

---

## 2. Copernicus DEM — Global 30m (GLO-30 Public) — `data/reaches/ladakh-skardu/elevation_u16.bin`, `normal_ao_2048.jpg`

- **Provider**: European Space Agency (ESA) & Airbus Defence and Space (via Registry of Open Data on AWS)
- **Attribution**: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.
- **License**: Copernicus DEM Open / Free Data License
- **Note**: Riverbeds are slightly adjusted for 3D display so rivers flow smoothly downhill; displayed elevations are read from the original uncarved Copernicus DEM.
- **Source**: https://registry.opendata.aws/copernicus-dem/

---

## 3. Sentinel-2 Cloudless 2016 Edition — `data/reaches/ladakh-skardu/sentinel2_2016_*.jpg`, `detail_tiles/*_2016.jpg`

- **Provider**: EOX IT Services GmbH
- **Attribution**: Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017).
- **License**: Creative Commons Attribution 4.0 International (CC BY 4.0) — https://creativecommons.org/licenses/by/4.0/
- **Source**: https://s2maps.eu/

---

## 4. OpenStreetMap Hydrography, Settlements, Peaks, Glaciers, Dams & Sacred Sites — `data/reaches/ladakh-skardu/*.json`

- **Provider**: OpenStreetMap Contributors
- **Attribution**: © OpenStreetMap contributors.
- **License**: Open Data Commons Open Database License (ODbL 1.0) — https://www.openstreetmap.org/copyright
- **Note**: Original OpenStreetMap river geometries are stored unchanged in `rivers.json` (`points`); smoothed valley-snapped display lines (`displayPoints`) are derived against Copernicus DEM 30 m for 3D rendering. Any Hindi names supplied by the editor where OpenStreetMap lacks `name:hi` are marked `"added by editor"` in the JSON files.
