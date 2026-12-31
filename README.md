# Indus 3D River Explorer — Ladakh to Skardu

Explore the **Indus River** in 3D from near **Nyoma** past **Leh**, **Nimmu**, **Khaltse**, **Suru confluence**, and **Shyok confluence** to **Skardu** and its downstream gorge towards Nanga Parbat, built strictly with real satellite imagery, elevation data, and OpenStreetMap rivers and places, in English and Hindi (**EN | हिं | Both**). लद्दाख से स्कर्दू तक।

![Indus 3D — Ladakh to Skardu (Nimmu Indus–Zanskar confluence)](./preview-indus.jpg)

> **Educational project. Heights and river paths are approximate. Not for navigation or safety use.**

---

## Section 1: Ladakh to Skardu / लद्दाख से स्कर्दू

- **True `1×` Physical Mountain Relief**: Built directly from 30 m Copernicus DEM GLO-30 heights (`651 m` to `7,705 m`) with an adaptive river-refined 3D terrain mesh.
- **Unbroken Indus & 12 Confirmed Tributaries**: The Indus is shown in silver-white alongside distinctly coloured tributaries traced to their OpenStreetMap headwaters or the map edge — including **Zanskar** (with **Stod** and **Markha**), **Suru** (with **Dras** and **Wakha Rong**), **Shyok** (with **Nubra** and **Hushe**), **Hanle**, **Sangeluma**, and **Shigar** — with an info card and beacon at every confluence.
- **Indus Tour (8 Stops)**: Flies smoothly down the Indus and pauses at **Nyoma**, **Upshi**, **Leh**, **Nimmu (Zanskar confluence)**, **Khaltse**, **Suru confluence**, **Shyok confluence**, and **Skardu**.
- **Extra Valley Waypoints**: Dedicated **Kargil** (`करगिल`) and **Dras** (`द्रास`) buttons in the top bar let you fly directly to those valleys and the Dras–Suru confluence without altering the main Indus tour.
- **Fly the River & Elevation Profile**: Continuous flight (`0.5×`–`4×` speed) starting from `0 km` along the full mapped Indus, plus an interactive bottom elevation profile scrubber.
- **Navigation, Search & Language (`EN | हिं | Both`)**: Orbit/pan/zoom with mouse or touch, keyboard free-fly (`WASD`/Arrows + `Q/E`), double-click anywhere for a Copernicus DEM elevation readout, click the compass to align North up, or search towns, peaks, glaciers, dams, and monasteries.

---

## Data Credits & Sources

All terrain, satellite imagery, rivers, and landmarks are built from open geospatial datasets:

- **3D Elevation (DEM)**: **Copernicus DEM GLO-30 (30 m)** — *produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.* ([AWS Open Data](https://registry.opendata.aws/copernicus-dem/)). *Riverbeds slightly adjusted (capped at 25 m) so rivers flow smoothly downhill; all displayed elevations are read from the original uncarved Copernicus DEM.*
- **Satellite Imagery**: **Sentinel-2 cloudless (2016 edition)** — [s2maps.eu](https://s2maps.eu/) by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017), licensed under **CC BY 4.0**. Original unmodified colours.
- **Rivers, Peaks, Towns, Glaciers, Dams & Sacred Sites**: **© OpenStreetMap contributors** ([openstreetmap.org/copyright](https://www.openstreetmap.org/copyright)), licensed under **ODbL 1.0**.
- **3D Engine**: **Three.js (r170)** — MIT License, © 2010–2024 Three.js authors ([threejs.org](https://threejs.org/)).

---

## Licensing

- **Application Code (`index.html`, `styles/`, `src/`)**: Licensed under the **MIT License** — see [`LICENSE`](./LICENSE).
- **Map Data (`data/`) & Third-Party Libraries (`vendor/`)**: Retain their own respective open licenses (Copernicus DEM, CC BY 4.0, ODbL 1.0, and Three.js MIT) — see [`THIRD_PARTY_LICENSES.md`](./THIRD_PARTY_LICENSES.md).
