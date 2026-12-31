# Indus 3D River Explorer — Ladakh to Attock

Explore the **Indus River** in 3D across two true-height Himalayan journeys — from near **Nyoma** past **Leh**, **Nimmu**, **Skardu**, **Nanga Parbat**, **Chilas**, **Dasu**, **Besham**, **Tarbela Dam**, and **Kabul confluence** to **Attock** — built strictly with real satellite imagery, elevation data, and OpenStreetMap rivers and places, in English and Hindi (**EN | हिं | Both**). लद्दाख से अटक तक।

![Indus 3D — Ladakh to Attock](./preview-indus.jpg)

> **Educational project. Heights and river paths are approximate. Not for navigation or safety use.**

---

## Sections

### 1. Ladakh to Skardu / लद्दाख से स्कर्दू
- **True `1×` Physical Mountain Relief**: Copernicus DEM GLO-30 (`651 m` to `7,705 m`) with an adaptive river-refined 3D terrain mesh.
- **Unbroken Indus & 12 Confirmed Tributaries**: Silver-white Indus alongside **Hanle**, **Zanskar** (with **Stod** and **Markha**), **Sangeluma**, **Suru** (with **Dras** and **Wakha Rong**), **Shyok** (with **Nubra** and **Hushe**), and **Shigar**, with an info card and beacon at every confluence.
- **Indus Tour (8 Stops)** + **Extra Valley Waypoints**: **Nyoma**, **Upshi**, **Leh**, **Nimmu (Zanskar confluence)**, **Khaltse**, **Suru confluence**, **Shyok confluence**, and **Skardu**, plus direct buttons for **Kargil** (`करगिल`) and **Dras** (`द्रास`).

### 2. Skardu to Attock / स्कर्दू से अटक
- **True `1×` Mountain Gorge Relief**: Copernicus DEM GLO-30 (`234 m` to `8,076 m`) with a finer `2049×1665` adaptive river-refined mesh (~204 m along narrow gorges).
- **Nanga Parbat Relief & Tarbela Lake**: Frames the `8,126 m` summit of **Nanga Parbat** together with the Indus gorge ~`7,022 m` below, and renders **Tarbela Lake** as flat water in its real OpenStreetMap reservoir shape alongside **Tarbela Dam**.
- **Unbroken Indus & 13 Confirmed Tributaries**: Silver-white Indus alongside **Shigar**, **Gilgit** (with **Hunza**), **Astore**, **Darel**, **Tangir**, **Kandia**, **Dubair**, **Allai Khwar**, **Siran**, **Kabul** (with **Swat**), and **Haro**, with confluence cards at every meeting.
- **Indus Gorge Tour (9 Stops)** + **Extra Valley Waypoints**: **Skardu**, **Gilgit confluence**, **Nanga Parbat view**, **Chilas**, **Dasu**, **Besham**, **Tarbela Dam**, **Kabul confluence**, and **Attock**, plus direct buttons for **Gilgit** (`गिलगित`) and **Hunza** (`हुंज़ा`).

---

## Navigation & Controls
- **Switch Sections**: Choose between **Ladakh to Skardu** and **Skardu to Attock** from the top-left menu (each section loads only when selected).
- **Guided Tour & Fly the River**: Watch the guided stop-by-stop tour or fly continuously (`0.5×`–`4×` speed) from `0 km` along the river, or scrub the bottom elevation profile.
- **Explore Freely**: Orbit/pan/zoom with mouse or touch, keyboard free-fly (`WASD`/Arrows + `Q/E`), double-click anywhere for an original Copernicus DEM elevation readout, click the compass to align North up, or search towns, peaks, glaciers, dams, and landmarks in **EN | हिं | Both**.

---

## Data Credits & Sources

All terrain, satellite imagery, rivers, reservoirs, and landmarks are built from open geospatial datasets:

- **3D Elevation (DEM)**: **Copernicus DEM GLO-30 (30 m)** — *produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved.* ([AWS Open Data](https://registry.opendata.aws/copernicus-dem/)). *Riverbeds slightly adjusted (capped at 25 m) so rivers flow smoothly downhill; all displayed elevations are read from the original uncarved Copernicus DEM.*
- **Satellite Imagery**: **Sentinel-2 cloudless (2016 edition)** — [s2maps.eu](https://s2maps.eu/) by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017), licensed under **CC BY 4.0**. Original unmodified colours.
- **Rivers, Reservoirs, Peaks, Towns, Glaciers & Landmarks**: **© OpenStreetMap contributors** ([openstreetmap.org/copyright](https://www.openstreetmap.org/copyright)), licensed under **ODbL 1.0**.
- **3D Engine**: **Three.js (r170)** — MIT License, © 2010–2024 Three.js authors ([threejs.org](https://threejs.org/)).

---

## Licensing

- **Application Code (`index.html`, `styles/`, `src/`)**: Licensed under the **MIT License** — see [`LICENSE`](./LICENSE).
- **Map Data (`data/`) & Third-Party Libraries (`vendor/`)**: Retain their own respective open licenses (Copernicus DEM, CC BY 4.0, ODbL 1.0, and Three.js MIT) — see [`THIRD_PARTY_LICENSES.md`](./THIRD_PARTY_LICENSES.md).
