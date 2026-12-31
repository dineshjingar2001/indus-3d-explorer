/**
 * 3D Terrain Mesh + Adaptive River-Refined Quadtree + Zoom-Aware Sentinel-2 Detail Patch Shader.
 *
 * Round 3 improvements:
 *  - Watertight 2:1 balanced quadtree terrain mesh when region.terrain.adaptiveMesh is present:
 *    fine vertex spacing along all rivers & confluences transitioning
 *    seamlessly without T-junctions to mid-slopes and outer mountains (~620k tris, 1 draw call).
 *  - Dynamic zoom imagery upgrade: auto-upgrades 2K -> 4K Sentinel-2 AND smoothly blends
 *    native high-res 1024x1024 Sentinel-2 detail patches around each tour stop when zoomed in.
 */

import * as THREE from "../vendor/three/three.module.min.js";

export class TerrainSystem {
  constructor(scene, renderer, reachData) {
    this.scene = scene;
    this.renderer = renderer;
    this.reachData = reachData;
    this.region = reachData.region;
    this.heightsM = reachData.heightsM;
    this.heightsOrigM = reachData.heightsOrigM || reachData.heightsM;
    this.riverDistU8 = reachData.riverDistU8 || null;
    this.adaptiveCfg = this.region.terrain.adaptiveMesh || null;
    this.detailPatches = this.region.terrain.detailPatches || [];

    this.cols = this.region.terrain.cols;
    this.rows = this.region.terrain.rows;
    this.worldW = this.region.projection.worldWidthM;
    this.worldD = this.region.projection.worldDepthM;

    this.stride = 1; // uniform fallback stride (1 or 2)
    this.quality = "balanced";
    const defEd = this.region.terrain.defaultImageryEdition;
    this.imageryEdition =
      defEd && this.region.terrain.imageryEditions?.[defEd]
        ? defEd
        : "2016";
    this.verticalScale = 1.0;

    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.terrainMesh = null;
    this.skirtMesh = null;
    this.textures = {
      baseCache: new Map(), // key: `${edition}:${high|balanced}`
      normalAo: null,
      detailCache: new Map(), // key: `${edition}:${patchId}`
      detailLoading: new Set(),
    };
    this.preloadedPatchKeys = new Set();
    this._upgradingBase4K = false;
    this._activeDetailKey = null;

    // 1x1 dummy texture so uDetailSatMap is always a valid bound sampler
    const dummyData = new Uint8Array([128, 128, 128, 255]);
    this._dummyTex = new THREE.DataTexture(dummyData, 1, 1);
    this._dummyTex.needsUpdate = true;

    this.uniforms = {
      uSatelliteMap: { value: null },
      uNormalAoMap: { value: null },
      uDetailSatMap: { value: this._dummyTex },
      uDetailBounds: { value: new THREE.Vector4(0, 0, 1, 1) }, // uMin, vMin, uMax, vMax
      uDetailBlend: { value: 0.0 },
      uSunDir: { value: new THREE.Vector3(-0.0269, 0.9511, 0.3078).normalize() },
      uFogColor: { value: new THREE.Color(0x0b1728) },
      uFogNear: { value: this.region.fogNearM || 105000.0 },
      uFogFar: { value: this.region.fogFarM || 280000.0 },
      uVerticalScale: { value: 1.0 },
    };

    this.material = this._createTerrainShaderMaterial();
    this.skirtMaterial = new THREE.MeshBasicMaterial({
      color: 0x0b1320,
      side: THREE.DoubleSide,
    });
    this._loader = new THREE.TextureLoader();
  }

  _loadTexture(url, isSrgb) {
    const maxAniso = Math.min(this.renderer.capabilities.getMaxAnisotropy(), 8);
    return new Promise((resolve, reject) => {
      this._loader.load(
        url,
        (tex) => {
          tex.wrapS = THREE.ClampToEdgeWrapping;
          tex.wrapT = THREE.ClampToEdgeWrapping;
          tex.anisotropy = maxAniso;
          if (isSrgb) {
            tex.colorSpace = THREE.SRGBColorSpace;
          }
          resolve(tex);
        },
        undefined,
        reject
      );
    });
  }

  _getEditionConfig(edition = this.imageryEdition) {
    const editions = this.region.terrain.imageryEditions;
    if (editions && editions[edition]) return editions[edition];
    const texCfg = this.region.terrain.textures;
    return {
      satelliteHigh: texCfg.satelliteHigh,
      satelliteBalanced: texCfg.satelliteBalanced,
      attributionShort: "Sentinel-2 cloudless (s2maps.eu) by EOX — Copernicus 2016–17 (CC BY 4.0)",
    };
  }

  _getPatchFile(patch, edition = this.imageryEdition) {
    if (edition === "2016" && patch.file2016) return patch.file2016;
    return patch.file;
  }

  /**
   * Decodes images off the main thread using createImageBitmap when available,
   * and uploads directly to GPU via renderer.initTexture so tour transitions stay 60 FPS.
   */
  async _loadTextureAsync(url, isSrgb, preUpload = false) {
    const maxAniso = Math.min(this.renderer.capabilities.getMaxAnisotropy(), 8);
    if (typeof createImageBitmap === "function") {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const blob = await res.blob();
        const bitmap = await createImageBitmap(blob, { imageOrientation: "flipY" });
        const tex = new THREE.Texture(bitmap);
        tex.flipY = false; // already flipped during off-thread decode
        tex.wrapS = THREE.ClampToEdgeWrapping;
        tex.wrapT = THREE.ClampToEdgeWrapping;
        tex.anisotropy = maxAniso;
        if (isSrgb) tex.colorSpace = THREE.SRGBColorSpace;
        tex.needsUpdate = true;
        if (preUpload && typeof this.renderer.initTexture === "function") {
          this.renderer.initTexture(tex);
        }
        return tex;
      } catch {
        // Fall back to standard TextureLoader
      }
    }
    return this._loadTexture(url, isSrgb);
  }

  async loadTextures(quality = "balanced", onProgress = () => {}) {
    this.quality = quality;
    const base = this.reachData.baseDir;
    const texCfg = this.region.terrain.textures;
    const edCfg = this._getEditionConfig(this.imageryEdition);

    onProgress(78, "Loading Sentinel-2 cloudless imagery & 30m DEM normal/AO relief...");
    const tierKey = quality === "high" ? "high" : "balanced";
    const satKey = `${this.imageryEdition}:${tierKey}`;
    const highKey = `${this.imageryEdition}:high`;
    const satFile = tierKey === "high" ? edCfg.satelliteHigh : edCfg.satelliteBalanced;

    const [satTex, normTex] = await Promise.all([
      this.textures.baseCache.has(satKey)
        ? Promise.resolve(this.textures.baseCache.get(satKey))
        : this._loadTextureAsync(`${base}/${satFile}`, true),
      this.textures.normalAo
        ? Promise.resolve(this.textures.normalAo)
        : this._loadTexture(`${base}/${texCfg.normalAo}`, false),
    ]);

    this.textures.baseCache.set(satKey, satTex);
    this.textures.normalAo = normTex;

    const preferredBase = this.textures.baseCache.get(highKey) || satTex;
    this.uniforms.uSatelliteMap.value = preferredBase;
    this.uniforms.uNormalAoMap.value = normTex;
  }

  async setImageryEdition(edition) {
    if (!this.region.terrain.imageryEditions?.[edition]) return false;
    if (this.imageryEdition === edition) return true;
    this.imageryEdition = edition;
    this._activeDetailKey = null;
    this.uniforms.uDetailBlend.value = 0.0;
    await this.loadTextures(this.quality);
    return true;
  }

  /** Preload 4K base imagery & a specific tour stop's detail patch BEFORE the tour reaches it */
  preloadDetailPatch(patchId) {
    if (!patchId || this.quality === "saver") return;
    const patch = this.detailPatches.find((p) => p.id === patchId);
    if (!patch) return;

    // Also pre-warm 4K base imagery for this edition
    const highKey = `${this.imageryEdition}:high`;
    if (!this.textures.baseCache.has(highKey) && !this._upgradingBase4K) {
      this._upgradingBase4K = true;
      const edCfg = this._getEditionConfig(this.imageryEdition);
      this._loadTextureAsync(`${this.reachData.baseDir}/${edCfg.satelliteHigh}`, true, true)
        .then((tex) => {
          this.textures.baseCache.set(highKey, tex);
          if (this.imageryEdition === highKey.split(":")[0]) {
            this.uniforms.uSatelliteMap.value = tex;
          }
          this._upgradingBase4K = false;
        })
        .catch(() => {
          this._upgradingBase4K = false;
        });
    }

    const cacheKey = `${this.imageryEdition}:${patch.id}`;
    if (this.textures.detailCache.has(cacheKey) || this.textures.detailLoading.has(cacheKey)) {
      return;
    }
    this.textures.detailLoading.add(cacheKey);
    const url = `${this.reachData.baseDir}/${this._getPatchFile(patch, this.imageryEdition)}`;
    this._loadTextureAsync(url, true, true)
      .then((tex) => {
        this.textures.detailCache.set(cacheKey, tex);
        this.preloadedPatchKeys.add(cacheKey);
        this.textures.detailLoading.delete(cacheKey);
      })
      .catch(() => {
        this.textures.detailLoading.delete(cacheKey);
      });
  }

  /**
   * Called dynamically during camera movement:
   *  1. Lazily upgrades base imagery from 2K -> 4K when zoomed closer than 55 km.
   *  2. Lazily loads & seamlessly blends native high-res Sentinel-2 detail patches when zoomed in.
   */
  updateZoomImagery(targetPos, orbitDistM) {
    const highKey = `${this.imageryEdition}:high`;
    const base4KDist = this.region.terrain.base4KUpgradeDistM || 55000;
    const patchMaxDist = this.region.terrain.detailPatchMaxDistM || 36000;
    const patchRadiusDeg = this.region.terrain.detailPatchRadiusDeg || 0.14;
    if (
      this.quality !== "saver" &&
      orbitDistM < base4KDist &&
      !this.textures.baseCache.has(highKey) &&
      !this._upgradingBase4K
    ) {
      this._upgradingBase4K = true;
      const edCfg = this._getEditionConfig(this.imageryEdition);
      this._loadTextureAsync(`${this.reachData.baseDir}/${edCfg.satelliteHigh}`, true, true)
        .then((tex) => {
          this.textures.baseCache.set(highKey, tex);
          if (this.imageryEdition === highKey.split(":")[0]) {
            this.uniforms.uSatelliteMap.value = tex;
          }
          this._upgradingBase4K = false;
        })
        .catch(() => {
          this._upgradingBase4K = false;
        });
    }

    if (!this.detailPatches.length || this.quality === "saver" || orbitDistM > patchMaxDist) {
      this.uniforms.uDetailBlend.value = 0.0;
      return;
    }

    const { lon, lat } = this.reachData.projector.xzToLonLat(targetPos.x, targetPos.z);
    let bestPatch = null;
    let bestDistDeg = Infinity;
    for (const p of this.detailPatches) {
      const d = Math.hypot(lon - p.centerLon, lat - p.centerLat);
      if (d < bestDistDeg) {
        bestDistDeg = d;
        bestPatch = p;
      }
    }

    if (!bestPatch || bestDistDeg > patchRadiusDeg) {
      this.uniforms.uDetailBlend.value = 0.0;
      return;
    }

    const cacheKey = `${this.imageryEdition}:${bestPatch.id}`;
    const cached = this.textures.detailCache.get(cacheKey);
    if (cached) {
      if (this._activeDetailKey !== cacheKey) {
        this._activeDetailKey = cacheKey;
        this.uniforms.uDetailSatMap.value = cached;
        const b = bestPatch.uvBounds;
        this.uniforms.uDetailBounds.value.set(b[0], b[1], b[2], b[3]);
      }
      const blendSpan = Math.max(14000, patchMaxDist * 0.4);
      const blend = THREE.MathUtils.clamp((patchMaxDist - orbitDistM) / blendSpan, 0.0, 1.0);
      this.uniforms.uDetailBlend.value = blend;
    } else if (!this.textures.detailLoading.has(cacheKey)) {
      this.preloadDetailPatch(bestPatch.id);
    }
  }

  async setQuality(quality) {
    const prevSaver = this.quality === "saver";
    const nextSaver = quality === "saver";
    this.quality = quality;
    const targetStride = nextSaver ? 2 : 1;
    const needRebuild = targetStride !== this.stride || prevSaver !== nextSaver || !this.terrainMesh;
    await this.loadTextures(quality);
    if (nextSaver) {
      const balKey = `${this.imageryEdition}:balanced`;
      this.uniforms.uSatelliteMap.value = this.textures.baseCache.get(balKey);
      this.uniforms.uDetailBlend.value = 0.0;
    }
    if (needRebuild) {
      this.stride = targetStride;
      this.buildGeometry();
    }
    return needRebuild;
  }

  setVerticalScale(scale) {
    this.verticalScale = scale;
    this.uniforms.uVerticalScale.value = scale;
    if (this.terrainMesh) this.terrainMesh.scale.y = scale;
    if (this.skirtMesh) this.skirtMesh.scale.y = scale;
  }

  setSunAngles(azimuthDeg, elevationDeg) {
    const az = THREE.MathUtils.degToRad(azimuthDeg);
    const el = THREE.MathUtils.degToRad(elevationDeg);
    const cosEl = Math.cos(el);
    const sx = Math.sin(az) * cosEl;
    const sy = Math.sin(el);
    const sz = -Math.cos(az) * cosEl;
    this.uniforms.uSunDir.value.set(sx, sy, sz).normalize();
  }

  buildGeometry() {
    if (this.terrainMesh) {
      this.group.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
    }
    if (this.skirtMesh) {
      this.group.remove(this.skirtMesh);
      this.skirtMesh.geometry.dispose();
    }

    if (this.adaptiveCfg && this.riverDistU8 && (this.cols - 1) % 8 === 0 && (this.rows - 1) % 8 === 0) {
      this._buildAdaptiveRiverQuadtreeGeometry();
    } else {
      this._buildUniformGeometry();
    }
  }

  /**
   * Builds a watertight 2:1 balanced quadtree terrain mesh:
   *  - Fine cells along river corridors & confluences (cell size = 1)
   *  - 130 m mid-slope cells (cell size = 2)
   *  - 260 m mountain cells (cell size = 4)
   *  - 520 m far-corner cells (cell size = 8)
   * Zero cracks/T-junctions via center-fan triangulation on transition boundaries, 1 draw call.
   */
  _buildAdaptiveRiverQuadtreeGeometry() {
    const cfg = this.adaptiveCfg;
    const cols = this.cols;
    const rows = this.rows;
    const B = 8; // root block span in high-res grid cells
    const bCols = (cols - 1) / B;
    const bRows = (rows - 1) / B;
    const dCols = cfg.distCols;
    const dRows = cfg.distRows;
    const saverMult = this.quality === "saver" ? 2 : 1;

    const blockSize = new Uint8Array(bRows * bCols);
    for (let br = 0; br < bRows; br++) {
      const v0 = (br * B) / (rows - 1);
      const v1 = ((br + 1) * B) / (rows - 1);
      const dr0 = Math.max(0, Math.floor(v0 * (dRows - 1)));
      const dr1 = Math.min(dRows - 1, Math.ceil(v1 * (dRows - 1)));
      for (let bc = 0; bc < bCols; bc++) {
        const u0 = (bc * B) / (cols - 1);
        const u1 = ((bc + 1) * B) / (cols - 1);
        const dc0 = Math.max(0, Math.floor(u0 * (dCols - 1)));
        const dc1 = Math.min(dCols - 1, Math.ceil(u1 * (dCols - 1)));

        let minDistTenths = 255;
        for (let dr = dr0; dr <= dr1; dr++) {
          const rowOff = dr * dCols;
          for (let dc = dc0; dc <= dc1; dc++) {
            const val = this.riverDistU8[rowOff + dc];
            if (val < minDistTenths) minDistTenths = val;
          }
        }
        const dKm = minDistTenths * 0.1;
        let s = 8;
        if (dKm <= cfg.fineRadiusKm) s = 1;
        else if (dKm <= cfg.midRadiusKm) s = 2;
        else if (dKm <= cfg.coarseRadiusKm) s = 4;
        blockSize[br * bCols + bc] = Math.min(8, s * saverMult);
      }
    }

    // Enforce 2:1 balance across 4-connected neighbor blocks
    for (let pass = 0; pass < 4; pass++) {
      let changed = false;
      for (let br = 0; br < bRows; br++) {
        for (let bc = 0; bc < bCols; bc++) {
          const idx = br * bCols + bc;
          let cur = blockSize[idx];
          if (br > 0 && blockSize[(br - 1) * bCols + bc] * 2 < cur) cur = blockSize[(br - 1) * bCols + bc] * 2;
          if (br < bRows - 1 && blockSize[(br + 1) * bCols + bc] * 2 < cur) cur = blockSize[(br + 1) * bCols + bc] * 2;
          if (bc > 0 && blockSize[br * bCols + (bc - 1)] * 2 < cur) cur = blockSize[br * bCols + (bc - 1)] * 2;
          if (bc < bCols - 1 && blockSize[br * bCols + (bc + 1)] * 2 < cur) cur = blockSize[br * bCols + (bc + 1)] * 2;
          if (cur !== blockSize[idx]) {
            blockSize[idx] = cur;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }

    const vertMap = new Int32Array(rows * cols);
    vertMap.fill(-1);
    const posList = [];
    const uvList = [];
    const idxList = [];
    let nextVertIdx = 0;

    const halfW = this.worldW * 0.5;
    const halfD = this.worldD * 0.5;
    const invColsM1 = 1.0 / (cols - 1);
    const invRowsM1 = 1.0 / (rows - 1);

    const getVert = (r, c) => {
      const flat = r * cols + c;
      let vi = vertMap[flat];
      if (vi === -1) {
        vi = nextVertIdx++;
        vertMap[flat] = vi;
        const fx = c * invColsM1;
        const fz = r * invRowsM1;
        posList.push(-halfW + fx * this.worldW, this.heightsM[flat], -halfD + fz * this.worldD);
        uvList.push(fx, 1.0 - fz);
      }
      return vi;
    };

    for (let br = 0; br < bRows; br++) {
      const rStart = br * B;
      for (let bc = 0; bc < bCols; bc++) {
        const cStart = bc * B;
        const s = blockSize[br * bCols + bc];
        const half = s >> 1;

        const nFiner = br > 0 && blockSize[(br - 1) * bCols + bc] < s;
        const sFiner = br < bRows - 1 && blockSize[(br + 1) * bCols + bc] < s;
        const wFiner = bc > 0 && blockSize[br * bCols + (bc - 1)] < s;
        const eFiner = bc < bCols - 1 && blockSize[br * bCols + (bc + 1)] < s;

        for (let r = rStart; r < rStart + B; r += s) {
          const onNorth = nFiner && r === rStart;
          const onSouth = sFiner && r + s === rStart + B;
          for (let c = cStart; c < cStart + B; c += s) {
            const onWest = wFiner && c === cStart;
            const onEast = eFiner && c + s === cStart + B;

            const nw = getVert(r, c);
            const ne = getVert(r, c + s);
            const sw = getVert(r + s, c);
            const se = getVert(r + s, c + s);

            if (!onNorth && !onSouth && !onWest && !onEast) {
              // Standard 2 upward CCW triangles
              idxList.push(nw, sw, ne, ne, sw, se);
            } else {
              // Watertight center-fan triangulation along CCW perimeter [NW, W?, SW, S?, SE, E?, NE, N?]
              const center = getVert(r + half, c + half);
              const ring = [nw];
              if (onWest) ring.push(getVert(r + half, c));
              ring.push(sw);
              if (onSouth) ring.push(getVert(r + s, c + half));
              ring.push(se);
              if (onEast) ring.push(getVert(r + half, c + s));
              ring.push(ne);
              if (onNorth) ring.push(getVert(r, c + half));

              const rLen = ring.length;
              for (let k = 0; k < rLen; k++) {
                idxList.push(center, ring[k], ring[(k + 1) % rLen]);
              }
            }
          }
        }
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(posList, 3));
    geom.setAttribute("uv", new THREE.Float32BufferAttribute(uvList, 2));
    geom.setIndex(idxList);
    geom.computeBoundingSphere();
    geom.computeBoundingBox();

    this.terrainMesh = new THREE.Mesh(geom, this.material);
    this.terrainMesh.scale.y = this.verticalScale;
    this.group.add(this.terrainMesh);

    this.skirtMesh = this._buildBorderSkirtFromDEM(4);
    this.skirtMesh.scale.y = this.verticalScale;
    this.group.add(this.skirtMesh);
  }

  _buildUniformGeometry() {
    const s = this.stride;
    const gCols = Math.floor((this.cols - 1) / s) + 1;
    const gRows = Math.floor((this.rows - 1) / s) + 1;
    const vertCount = gCols * gRows;

    const positions = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);

    const halfW = this.worldW * 0.5;
    const halfD = this.worldD * 0.5;

    let ptrP = 0;
    let ptrU = 0;
    for (let gr = 0; gr < gRows; gr++) {
      const r = gr * s;
      const fz = r / (this.rows - 1);
      const z = -halfD + fz * this.worldD;
      const v = 1.0 - fz;

      for (let gc = 0; gc < gCols; gc++) {
        const c = gc * s;
        const fx = c / (this.cols - 1);
        const x = -halfW + fx * this.worldW;
        const y = this.heightsM[r * this.cols + c];

        positions[ptrP++] = x;
        positions[ptrP++] = y;
        positions[ptrP++] = z;

        uvs[ptrU++] = fx;
        uvs[ptrU++] = v;
      }
    }

    const quadCount = (gCols - 1) * (gRows - 1);
    const indices =
      vertCount > 65535 ? new Uint32Array(quadCount * 6) : new Uint16Array(quadCount * 6);

    let ptrI = 0;
    for (let gr = 0; gr < gRows - 1; gr++) {
      const rowBase = gr * gCols;
      const nextRowBase = (gr + 1) * gCols;
      for (let gc = 0; gc < gCols - 1; gc++) {
        const i00 = rowBase + gc;
        const i10 = rowBase + gc + 1;
        const i01 = nextRowBase + gc;
        const i11 = nextRowBase + gc + 1;
        indices[ptrI++] = i00;
        indices[ptrI++] = i01;
        indices[ptrI++] = i10;
        indices[ptrI++] = i10;
        indices[ptrI++] = i01;
        indices[ptrI++] = i11;
      }
    }

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geom.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geom.setIndex(new THREE.BufferAttribute(indices, 1));
    geom.computeBoundingSphere();
    geom.computeBoundingBox();

    this.terrainMesh = new THREE.Mesh(geom, this.material);
    this.terrainMesh.scale.y = this.verticalScale;
    this.group.add(this.terrainMesh);

    this.skirtMesh = this._buildBorderSkirtFromDEM(s);
    this.skirtMesh.scale.y = this.verticalScale;
    this.group.add(this.skirtMesh);
  }

  _buildBorderSkirtFromDEM(step = 2) {
    const halfW = this.worldW * 0.5;
    const halfD = this.worldD * 0.5;
    const pts = [];

    const pushRC = (r, c) => {
      const fx = c / (this.cols - 1);
      const fz = r / (this.rows - 1);
      pts.push([
        -halfW + fx * this.worldW,
        this.heightsM[r * this.cols + c],
        -halfD + fz * this.worldD,
      ]);
    };

    for (let c = 0; c < this.cols; c += step) pushRC(0, c);
    for (let r = step; r < this.rows; r += step) pushRC(r, this.cols - 1);
    for (let c = this.cols - 1 - step; c >= 0; c -= step) pushRC(this.rows - 1, c);
    for (let r = this.rows - 1 - step; r >= 0; r -= step) pushRC(r, 0);

    const n = pts.length;
    const skirtPos = new Float32Array(n * 2 * 3);
    const skirtIdx = new Uint32Array((n - 1) * 6);
    for (let i = 0; i < n; i++) {
      const [x, y, z] = pts[i];
      const p = i * 6;
      skirtPos[p] = x;
      skirtPos[p + 1] = y;
      skirtPos[p + 2] = z;
      skirtPos[p + 3] = x;
      skirtPos[p + 4] = 0.0;
      skirtPos[p + 5] = z;
    }
    let ptr = 0;
    for (let i = 0; i < n - 1; i++) {
      const t0 = i * 2, b0 = t0 + 1, t1 = (i + 1) * 2, b1 = t1 + 1;
      skirtIdx[ptr++] = t0;
      skirtIdx[ptr++] = b0;
      skirtIdx[ptr++] = t1;
      skirtIdx[ptr++] = t1;
      skirtIdx[ptr++] = b0;
      skirtIdx[ptr++] = b1;
    }

    const sGeom = new THREE.BufferGeometry();
    sGeom.setAttribute("position", new THREE.BufferAttribute(skirtPos, 3));
    sGeom.setIndex(new THREE.BufferAttribute(skirtIdx, 1));
    return new THREE.Mesh(sGeom, this.skirtMaterial);
  }

  sampleMeshHeight(x, z, includeScale = true) {
    return this._sampleHeightArray(this.heightsM, x, z, includeScale);
  }

  /** Sample ORIGINAL uncarved Copernicus 30m DEM elevation (always used for displayed elevations) */
  sampleOriginalElevation(x, z) {
    return this._sampleHeightArray(this.heightsOrigM, x, z, false);
  }

  _sampleHeightArray(arr, x, z, includeScale = true) {
    const halfW = this.worldW * 0.5;
    const halfD = this.worldD * 0.5;

    const ux = THREE.MathUtils.clamp((x + halfW) / this.worldW, 0.0, 1.0);
    const uz = THREE.MathUtils.clamp((z + halfD) / this.worldD, 0.0, 1.0);

    const s = this.adaptiveCfg ? 1 : this.stride;
    const gCols = Math.floor((this.cols - 1) / s) + 1;
    const gRows = Math.floor((this.rows - 1) / s) + 1;

    const gx = ux * (gCols - 1);
    const gz = uz * (gRows - 1);
    const gc0 = Math.min(Math.floor(gx), gCols - 2);
    const gr0 = Math.min(Math.floor(gz), gRows - 2);
    const fx = gx - gc0;
    const fz = gz - gr0;

    const c0 = gc0 * s, c1 = (gc0 + 1) * s;
    const r0 = gr0 * s, r1 = (gr0 + 1) * s;

    const h00 = arr[r0 * this.cols + c0];
    const h10 = arr[r0 * this.cols + c1];
    const h01 = arr[r1 * this.cols + c0];
    const h11 = arr[r1 * this.cols + c1];

    const h =
      fx + fz <= 1.0
        ? h00 + fx * (h10 - h00) + fz * (h01 - h00)
        : h11 + (1.0 - fx) * (h01 - h11) + (1.0 - fz) * (h10 - h11);
    return includeScale ? h * this.verticalScale : h;
  }

  isOccludedByTerrain(worldPt, cameraPos) {
    const dx = cameraPos.x - worldPt.x;
    const dy = cameraPos.y - worldPt.y;
    const dz = cameraPos.z - worldPt.z;
    const horizDist = Math.hypot(dx, dz);
    if (horizDist < 900.0) return false;

    const maxCheckM = Math.min(horizDist * 0.88, 46000.0);
    const steps = 8;
    for (let i = 1; i <= steps; i++) {
      const frac = ((i / steps) * maxCheckM) / horizDist;
      const sx = worldPt.x + dx * frac;
      const sy = worldPt.y + dy * frac;
      const sz = worldPt.z + dz * frac;
      const terrainY = this.sampleMeshHeight(sx, sz, true);
      if (terrainY > sy + 115.0) return true;
    }
    return false;
  }

  _createTerrainShaderMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying float vCamDist;

        void main() {
          vUv = uv;
          vec4 worldPosition = modelMatrix * vec4(position, 1.0);
          vWorldPos = worldPosition.xyz;
          vec4 mvPosition = viewMatrix * worldPosition;
          vCamDist = -mvPosition.z;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D uSatelliteMap;
        uniform sampler2D uNormalAoMap;
        uniform sampler2D uDetailSatMap;
        uniform vec4 uDetailBounds;
        uniform float uDetailBlend;
        uniform vec3 uSunDir;
        uniform vec3 uFogColor;
        uniform float uFogNear;
        uniform float uFogFar;
        uniform float uVerticalScale;

        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying float vCamDist;

        void main() {
          vec3 satColor = texture2D(uSatelliteMap, vUv).rgb;

          // Seamlessly blend native high-res Sentinel-2 detail patch when zoomed in near a tour stop
          if (uDetailBlend > 0.005) {
            vec2 duv = (vUv - uDetailBounds.xy) / max(uDetailBounds.zw - uDetailBounds.xy, vec2(0.0001));
            if (duv.x > 0.0 && duv.x < 1.0 && duv.y > 0.0 && duv.y < 1.0) {
              vec3 detailCol = texture2D(uDetailSatMap, duv).rgb;
              float edgeX = min(duv.x, 1.0 - duv.x);
              float edgeY = min(duv.y, 1.0 - duv.y);
              float feather = smoothstep(0.0, 0.14, min(edgeX, edgeY));
              satColor = mix(satColor, detailCol, feather * uDetailBlend);
            }
          }

          vec3 nao = texture2D(uNormalAoMap, vUv).rgb;
          float nx = (nao.r * 2.0 - 1.0) * uVerticalScale;
          float nz = (nao.g * 2.0 - 1.0) * uVerticalScale;
          float ny = sqrt(max(0.02, 1.0 - clamp(nx * nx + nz * nz, 0.0, 0.98)));
          vec3 N = normalize(vec3(nx, ny, nz));
          float ao = nao.b;

          float sunNdotL = max(dot(N, uSunDir), 0.0);
          float skyFill = 0.5 + 0.5 * N.y;

          // Isolate genuine white snow/glaciers (high luminance + low colour chroma) from bright desert sand
          float maxC = max(satColor.r, max(satColor.g, satColor.b));
          float minC = min(satColor.r, min(satColor.g, satColor.b));
          float chroma = maxC - minC;
          float luminance = dot(satColor, vec3(0.299, 0.587, 0.114));
          float snowMask = smoothstep(0.42, 0.72, luminance) * (1.0 - smoothstep(0.08, 0.22, chroma));

          // Natural neutral-cool alpine lighting (lower exposure & cooler R/G vs B to eliminate yellow cast
          // without altering any satellite imagery files — bare slopes read earthy brown/grey)
          vec3 sunLight = vec3(0.61, 0.66, 0.79) * (0.12 + 0.76 * sunNdotL);
          vec3 hemiLight = mix(vec3(0.14, 0.17, 0.24), vec3(0.24, 0.28, 0.36), skyFill);

          // Crisp directional relief on snow & glaciers so peaks stay white on sunlit faces with visible blue-grey slopes
          vec3 snowSun = vec3(0.89, 0.90, 0.92) * (0.07 + 0.85 * sunNdotL);
          vec3 snowHemi = mix(vec3(0.14, 0.19, 0.29), vec3(0.21, 0.26, 0.35), skyFill);

          vec3 viewDir = normalize(cameraPosition - vWorldPos);
          vec3 halfVec = normalize(uSunDir + viewDir);
          float spec = pow(max(dot(N, halfVec), 0.0), 36.0) * snowMask * 0.018;

          vec3 combinedLight = mix(sunLight + hemiLight, snowSun + snowHemi, snowMask * 0.92);
          float aoShade = mix(mix(0.58, 1.03, ao), mix(0.48, 0.99, ao), snowMask);

          vec3 lit = satColor * combinedLight * aoShade + spec;

          // Gentle highlight roll-off above 0.78 so snow peaks stay clean bright white while keeping slope shading
          vec3 over = max(lit - vec3(0.78), vec3(0.0));
          lit = min(lit, vec3(0.78)) + over / (vec3(1.0) + over * 2.3);

          float fogFactor = smoothstep(uFogNear, uFogFar, vCamDist);
          vec3 finalCol = mix(lit, uFogColor, fogFactor * 0.68);

          gl_FragColor = vec4(finalCol, 1.0);
          #include <colorspace_fragment>
        }
      `,
    });
  }

  dispose() {
    if (this.terrainMesh) {
      this.group.remove(this.terrainMesh);
      this.terrainMesh.geometry.dispose();
    }
    if (this.skirtMesh) {
      this.group.remove(this.skirtMesh);
      this.skirtMesh.geometry.dispose();
    }
    for (const tex of this.textures.baseCache.values()) {
      tex.dispose();
    }
    this.textures.baseCache.clear();
    if (this.textures.normalAo) {
      this.textures.normalAo.dispose();
      this.textures.normalAo = null;
    }
    for (const tex of this.textures.detailCache.values()) {
      tex.dispose();
    }
    this.textures.detailCache.clear();
    this._dummyTex.dispose();
    this.material.dispose();
    this.skirtMaterial.dispose();
    this.scene.remove(this.group);
  }
}
