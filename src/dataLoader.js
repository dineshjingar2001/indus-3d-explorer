/**
 * Modular data loader for Indus 3D River Explorer.
 * Designed so additional reaches along the Indus basin can be dropped into
 * data/reaches/<reach-id>/ and registered in data/manifest.json.
 */

export async function loadManifest() {
  const res = await fetch("./data/manifest.json");
  if (!res.ok) throw new Error(`Failed to load manifest.json (${res.status})`);
  return res.json();
}

export async function loadReachData(reachPath, onProgress = () => {}) {
  onProgress(12, "Loading regional projection & terrain metadata...");
  const regionRes = await fetch(`./${reachPath}`);
  if (!regionRes.ok) throw new Error(`Failed to load ${reachPath} (${regionRes.status})`);
  const region = await regionRes.json();

  const baseDir = `./${reachPath.substring(0, reachPath.lastIndexOf("/"))}`;

  onProgress(25, "Streaming Copernicus 30m DEM heightfield...");
  const elePromise = fetch(`${baseDir}/${region.terrain.elevationFile}`).then((r) => {
    if (!r.ok) throw new Error("Failed to load elevation_u16.bin");
    return r.arrayBuffer();
  });

  const adaptiveCfg = region.terrain.adaptiveMesh;
  const distPromise = adaptiveCfg
    ? fetch(`${baseDir}/${adaptiveCfg.riverDistFile}`).then((r) => (r.ok ? r.arrayBuffer() : null))
    : Promise.resolve(null);

  const carveFile = region.terrain.riverCarveFile;
  const carvePromise = carveFile
    ? fetch(`${baseDir}/${carveFile}`).then((r) => (r.ok ? r.arrayBuffer() : null))
    : Promise.resolve(null);

  onProgress(40, "Loading OpenStreetMap hydrography & confluence...");
  const riversPromise = fetch(`${baseDir}/${region.datasets.rivers}`).then((r) => r.json());
  const glaciersPromise = fetch(`${baseDir}/${region.datasets.glaciers}`).then((r) => r.json());
  const waterBodiesPromise = region.datasets.waterBodies
    ? fetch(`${baseDir}/${region.datasets.waterBodies}`).then((r) => (r.ok ? r.json() : null))
    : Promise.resolve(null);
  const sourcesPromise = fetch(`${baseDir}/${region.datasets.sources}`).then((r) => r.json());

  const landmarkPromises = region.datasets.landmarks.map((file) =>
    fetch(`${baseDir}/${file}`).then((r) => r.json())
  );

  const [eleBuffer, distBuffer, carveBuffer, rivers, glaciers, waterBodies, sources, ...landmarkGroups] = await Promise.all([
    eleBufferPromiseWrap(elePromise, onProgress),
    distPromise,
    carvePromise,
    riversPromise,
    glaciersPromise,
    waterBodiesPromise,
    sourcesPromise,
    ...landmarkPromises,
  ]);

  onProgress(72, "Unpacking 16-bit elevation samples & OSM landmarks...");
  const u16 = new Uint16Array(eleBuffer);
  const { cols, rows, eleMinM, eleMaxM } = region.terrain;
  // heightsOrigM = 100% original uncarved Copernicus 30m DEM (used for all displayed elevations)
  const heightsOrigM = new Float32Array(cols * rows);
  const scale = (eleMaxM - eleMinM) / 65535.0;
  for (let i = 0; i < u16.length; i++) {
    heightsOrigM[i] = eleMinM + u16[i] * scale;
  }

  // heightsM = mesh heights with subtle (<=25m) riverbed downhill adjustment applied if present
  const heightsM = new Float32Array(heightsOrigM);
  if (carveBuffer && carveBuffer.byteLength >= 4) {
    const view = new DataView(carveBuffer);
    const count = view.getUint32(0, true);
    const idxArr = new Uint32Array(carveBuffer, 4, count);
    const deltaArr = new Float32Array(carveBuffer, 4 + count * 4, count);
    for (let i = 0; i < count; i++) {
      const flat = idxArr[i];
      if (flat < heightsM.length) {
        heightsM[flat] = Math.max(eleMinM, heightsM[flat] - deltaArr[i]);
      }
    }
  }

  const landmarks = [];
  for (const group of landmarkGroups) {
    if (group && Array.isArray(group.items)) {
      landmarks.push(...group.items);
    }
  }

  const projector = createProjector(region);

  const riverDistU8 = distBuffer ? new Uint8Array(distBuffer) : null;

  return {
    baseDir,
    region,
    heightsM,
    heightsOrigM,
    riverDistU8,
    rivers,
    glaciers,
    waterBodies,
    landmarks,
    sources,
    projector,
  };
}

async function eleBufferPromiseWrap(promise, onProgress) {
  const buf = await promise;
  onProgress(58, "Copernicus DEM heightmap received...");
  return buf;
}

export function createProjector(region) {
  const { centerLon, centerLat, metersPerDegLon, metersPerDegLat, worldWidthM, worldDepthM } =
    region.projection;
  const { lonMin, lonMax, latMin, latMax } = region.bbox;

  return {
    worldWidthM,
    worldDepthM,
    lonLatToXZ(lon, lat) {
      const x = (lon - centerLon) * metersPerDegLon;
      const z = (centerLat - lat) * metersPerDegLat; // +Z South, -Z North
      return { x, z };
    },
    xzToLonLat(x, z) {
      const lon = centerLon + x / metersPerDegLon;
      const lat = centerLat - z / metersPerDegLat;
      return { lon, lat };
    },
    lonLatToUV(lon, lat) {
      const u = (lon - lonMin) / (lonMax - lonMin);
      const v = (lat - latMin) / (latMax - latMin);
      return { u, v };
    },
  };
}
