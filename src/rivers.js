/**
 * 3D Terrain-Hugging Glowing River Ribbons + Multi-Confluence Beacons + Glacier Outlines.
 *
 * Round 1 improvements:
 *  - Chaikin centerline smoothing (with exact confluence endpoints pinned) + uniform resampling
 *  - Rounded arc-bevel joins & curvature-clamped offsets -> zero jagged spikes or bowtie foldovers
 *  - Smooth canyon-floor draping + subtle camera-toward vertex bias -> no edges cutting into terrain
 *  - ~40% narrower ribbons with softer translucent NormalBlending glow (no blinding additive blowout)
 */

import * as THREE from "../vendor/three/three.module.min.js";

export class RiverSystem {
  constructor(scene, terrain, reachData) {
    this.scene = scene;
    this.terrain = terrain;
    this.reachData = reachData;
    this.projector = reachData.projector;
    this.riversData = reachData.rivers;
    this.glaciersData = reachData.glaciers;

    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.mainRiversMesh = null;
    this.tributariesMesh = null;
    this.glacierLine = null;
    this.confluenceBeacons = [];

    this.showTributaries = true;
    this.showGlacierOutline = true;
    this.ribbonAuditCenters = {};
    this._extraTextures = [];

    this.uniforms = {
      uTime: { value: 0.0 },
      uCamPos: { value: new THREE.Vector3() },
      uViewBiasMax: { value: reachData.region.ribbonViewBiasMaxM || 42.0 },
    };

    this.riverMaterial = this._createRiverGlowMaterial();
  }

  build() {
    this.disposeMeshes();

    const mainSpecs = [];
    const tribSpecs = [];
    const overviewSpecs = [];

    for (const r of this.riversData.rivers) {
      if (r.hidden) continue;
      if (r.overviewFadeNearM) {
        overviewSpecs.push(r);
      } else if (r.role === "tributary") {
        tribSpecs.push(r);
      } else {
        mainSpecs.push(r);
      }
    }

    this.mainRiversMesh = this._buildMergedRibbonMesh(mainSpecs, 1.0);
    if (this.mainRiversMesh) {
      this.mainRiversMesh.renderOrder = 4;
      this.group.add(this.mainRiversMesh);
    }

    if (overviewSpecs.length) {
      const ovMesh = this._buildMergedRibbonMesh(overviewSpecs, 1.0);
      if (ovMesh) {
        const s0 = overviewSpecs[0];
        ovMesh.material = this._createOverviewFadeRibbonMaterial(
          s0.overviewFadeNearM || 65000.0,
          s0.overviewFadeFarM || 150000.0
        );
        ovMesh.renderOrder = 4;
        this.group.add(ovMesh);
      }
    }

    this.tributariesMesh = this._buildMergedRibbonMesh(tribSpecs, 0.65);
    if (this.tributariesMesh) {
      this.tributariesMesh.renderOrder = 3;
      this.tributariesMesh.visible = this.showTributaries;
      this.group.add(this.tributariesMesh);
    }

    this._buildWaterBodies();
    this._buildBarrageStructures();
    this._buildGlacierOutline();
    this._buildConfluenceBeacons();
  }

  setTributariesVisible(visible) {
    this.showTributaries = visible;
    if (this.tributariesMesh) this.tributariesMesh.visible = visible;
  }

  setGlacierOutlineVisible(visible) {
    this.showGlacierOutline = visible;
    if (this.glacierLine) this.glacierLine.visible = visible;
  }

  update(elapsedSec, camera) {
    this.uniforms.uTime.value = elapsedSec;
    this.uniforms.uCamPos.value.copy(camera.position);

    const maxBeaconScale = this.reachData.region.beaconScaleMax || 2.25;
    for (let idx = 0; idx < this.confluenceBeacons.length; idx++) {
      const bObj = this.confluenceBeacons[idx];
      const dist = camera.position.distanceTo(bObj.group.position);
      const s = THREE.MathUtils.clamp(dist / 36000.0, 0.28, maxBeaconScale);
      bObj.group.scale.setScalar(s);

      const phaseOffset = idx * 0.21;
      const p1 = (elapsedSec * 0.45 + phaseOffset) % 1.0;
      const p2 = (elapsedSec * 0.45 + phaseOffset + 0.5) % 1.0;

      bObj.ring1.scale.setScalar(0.55 + p1 * 2.1);
      bObj.ring1.material.opacity = (1.0 - p1) * 0.78;
      bObj.ring2.scale.setScalar(0.55 + p2 * 2.1);
      bObj.ring2.material.opacity = (1.0 - p2) * 0.78;
    }
  }

  /**
   * Smooths raw OSM river vertices via decimation + 2 Chaikin corner-cutting passes
   * while keeping exact start & end coordinates (confluence vertices) pinned verbatim.
   */
  _smoothCenterline(rawPts) {
    // 1. Lightly remove micro-duplicates closer than 25m while keeping start & end exact
    const simplified = [rawPts[0]];
    for (let i = 1; i < rawPts.length - 1; i++) {
      const prev = simplified[simplified.length - 1];
      const curr = rawPts[i];
      if (Math.hypot(curr.x - prev.x, curr.z - prev.z) >= 25.0) {
        simplified.push(curr);
      }
    }
    simplified.push(rawPts[rawPts.length - 1]);
    if (simplified.length < 3) return simplified;

    // 2. One pass of Chaikin smoothing (endpoints fixed) — preserves valley-snapped bends tightly
    let pts = simplified;
    for (let pass = 0; pass < 1; pass++) {
      const next = [pts[0]];
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        next.push({
          x: a.x * 0.75 + b.x * 0.25,
          z: a.z * 0.75 + b.z * 0.25,
          ele: a.ele * 0.75 + b.ele * 0.25,
          km: a.km * 0.75 + b.km * 0.25,
          inLake: (a.inLake || 0) * 0.75 + (b.inLake || 0) * 0.25,
          wScale: (a.wScale ?? 1) * 0.75 + (b.wScale ?? 1) * 0.25,
        });
        next.push({
          x: a.x * 0.25 + b.x * 0.75,
          z: a.z * 0.25 + b.z * 0.75,
          ele: a.ele * 0.25 + b.ele * 0.75,
          km: a.km * 0.25 + b.km * 0.75,
          inLake: (a.inLake || 0) * 0.25 + (b.inLake || 0) * 0.75,
          wScale: (a.wScale ?? 1) * 0.25 + (b.wScale ?? 1) * 0.75,
        });
      }
      next.push(pts[pts.length - 1]);
      pts = next;
    }

    // 3. Resample evenly (default 42m for mountain reaches; configurable for 582km plains reaches)
    const resampled = [pts[0]];
    let accum = 0;
    const step = this.reachData.region.ribbonResampleStepM || 42.0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1];
      const b = pts[i];
      const segLen = Math.hypot(b.x - a.x, b.z - a.z);
      if (segLen < 1e-3) continue;
      let d = step - accum;
      while (d <= segLen) {
        const t = d / segLen;
        resampled.push({
          x: a.x + (b.x - a.x) * t,
          z: a.z + (b.z - a.z) * t,
          ele: a.ele + (b.ele - a.ele) * t,
          km: a.km + (b.km - a.km) * t,
          inLake: (a.inLake || 0) + ((b.inLake || 0) - (a.inLake || 0)) * t,
          wScale: (a.wScale ?? 1) + ((b.wScale ?? 1) - (a.wScale ?? 1)) * t,
        });
        d += step;
      }
      accum = segLen - (d - step);
    }
    const last = pts[pts.length - 1];
    const tail = resampled[resampled.length - 1];
    if (Math.hypot(last.x - tail.x, last.z - tail.z) > 6.0) {
      resampled.push(last);
    } else {
      resampled[resampled.length - 1] = last;
    }
    return resampled;
  }

  _buildMergedRibbonMesh(riverList, opacityScale = 1.0) {
    if (!riverList.length) return null;

    const allPositions = [];
    const allSideOffsets = [];
    const allUvs = [];
    const allColors = [];
    const allIndices = [];
    let vertexOffset = 0;

    for (const river of riverList) {
      // Use valley-snapped displayPoints when present; original OSM line stays untouched in river.points
      const pts = river.displayPoints || river.points;
      if (!pts || pts.length < 2) continue;

      const col = new THREE.Color(river.color);
      // ~40% narrower than previous (2.2 -> 1.26) for crisp valley fit and refined visual weight
      const baseHalfWidth = river.widthMeters * 1.26;
      const useSub5 = Boolean(river.subdivideCrossSection);

      const rawWorld = pts.map((p) => {
        const { x, z } = this.projector.lonLatToXZ(p[0], p[1]);
        return { x, z, ele: p[2], km: p[3], inLake: p[5] || 0, wScale: p[6] !== undefined ? p[6] : 1.0 };
      });
      const smoothPts = this._smoothCenterline(rawWorld);
      const n = smoothPts.length;
      if (n < 2) continue;

      // Bounded downhill-preferring 3D centerline draping:
      //  - Floor: ty + 4.5 m (zero underground gaps)
      //  - Cap:   ty + 28.5 m (strictly < 30 m ceiling; absorbs small uphill DEM bumps without floating >30m)
      const terrYArr = new Float32Array(n);
      const smoothCenterY = new Float32Array(n);
      const maxClear = this.reachData.region.ribbonMaxClearM || 28.5;
      const minClear = maxClear > 50 ? 28.0 : 4.5;
      const targetClear = maxClear > 50 ? 46.0 : 8.5;

      for (let i = 0; i < n; i++) {
        terrYArr[i] = this.terrain.sampleMeshHeight(smoothPts[i].x, smoothPts[i].z, true);
        const baseY = terrYArr[i] + targetClear;
        if (i === 0) {
          smoothCenterY[i] = baseY;
        } else {
          const monoY = Math.min(smoothCenterY[i - 1], baseY);
          smoothCenterY[i] = Math.max(monoY, terrYArr[i] + minClear);
        }
      }

      // Bounded backward relaxation + multi-pass smoothing:
      // Smooths abrupt vertical kinks/humps across ~500m while strictly staying within [minClear, maxClear]
      // (zero underground gaps, zero >30m floating, 25m terrain carve cap untouched).
      for (let pass = 0; pass < 14; pass++) {
        for (let i = n - 2; i >= 0; i--) {
          if (smoothCenterY[i] < smoothCenterY[i + 1]) {
            smoothCenterY[i] = Math.min(smoothCenterY[i + 1], terrYArr[i] + maxClear);
          }
        }
        // Gentle smoothing inside [minClear, maxClear] to eliminate abrupt vertical kinks
        for (let i = 1; i < n - 1; i++) {
          const avg = 0.25 * smoothCenterY[i - 1] + 0.5 * smoothCenterY[i] + 0.25 * smoothCenterY[i + 1];
          smoothCenterY[i] = THREE.MathUtils.clamp(avg, terrYArr[i] + minClear, terrYArr[i] + maxClear);
        }
      }
      // Final downhill tightening pass strictly respecting [minClear, maxClear]
      for (let i = n - 2; i >= 0; i--) {
        if (smoothCenterY[i] < smoothCenterY[i + 1]) {
          smoothCenterY[i] = Math.min(smoothCenterY[i + 1], terrYArr[i] + maxClear);
        }
      }

      // Build ribbon cross-section frames with rounded bevel sub-frames on sharp turns
      const frames = [];
      for (let i = 0; i < n; i++) {
        const curr = smoothPts[i];
        const prev = smoothPts[Math.max(0, i - 1)];
        const next = smoothPts[Math.min(n - 1, i + 1)];

        let txIn = curr.x - prev.x;
        let tzIn = curr.z - prev.z;
        const lenIn = Math.hypot(txIn, tzIn);
        if (lenIn > 1e-4) {
          txIn /= lenIn;
          tzIn /= lenIn;
        }

        let txOut = next.x - curr.x;
        let tzOut = next.z - curr.z;
        const lenOut = Math.hypot(txOut, tzOut);
        if (lenOut > 1e-4) {
          txOut /= lenOut;
          tzOut /= lenOut;
        }

        if (i === 0) {
          txIn = txOut;
          tzIn = tzOut;
        } else if (i === n - 1) {
          txOut = txIn;
          tzOut = tzIn;
        }

        const dotT = THREE.MathUtils.clamp(txIn * txOut + tzIn * tzOut, -1.0, 1.0);
        const turnAngle = Math.acos(dotT);
        const crossSign = txIn * tzOut - tzIn * txOut; // >0 right turn, <0 left turn

        // Estimate local curvature radius to clamp inner ribbon half-width and prevent bowties
        const halfWidth = baseHalfWidth * (curr.wScale ?? 1.0);
        const segScale = Math.max(40.0, Math.min(lenIn || 70.0, lenOut || 70.0));
        const localRadius = turnAngle > 0.06 ? segScale / (2.0 * Math.sin(turnAngle * 0.5)) : 1e6;
        const innerCap = Math.min(halfWidth, Math.max(halfWidth * 0.35, localRadius * 0.58));

        const leftW = crossSign < 0 ? innerCap : halfWidth;
        const rightW = crossSign > 0 ? innerCap : halfWidth;
        const ovW = baseHalfWidth * Math.max(0.58, curr.wScale ?? 1.0);

        if (turnAngle > 0.22 && i > 0 && i < n - 1) {
          // Insert smooth rounded arc-bevel frames rotating the normal gradually across the bend
          const steps = Math.min(4, Math.ceil(turnAngle / 0.22));
          const a0 = Math.atan2(tzIn, txIn);
          let da = Math.atan2(tzOut, txOut) - a0;
          if (da > Math.PI) da -= Math.PI * 2;
          if (da < -Math.PI) da += Math.PI * 2;
          for (let s = 0; s <= steps; s++) {
            const frac = s / steps;
            const ang = a0 + da * frac;
            const tx = Math.cos(ang);
            const tz = Math.sin(ang);
            frames.push({
              x: curr.x,
              y: smoothCenterY[i],
              z: curr.z,
              km: curr.km,
              inLake: curr.inLake || 0,
              px: -tz,
              pz: tx,
              leftW,
              rightW,
              ovW,
            });
          }
        } else {
          let tx = txIn + txOut;
          let tz = tzIn + tzOut;
          const tLen = Math.hypot(tx, tz) || 1.0;
          tx /= tLen;
          tz /= tLen;
          frames.push({
            x: curr.x,
            y: smoothCenterY[i],
            z: curr.z,
            km: curr.km,
            inLake: curr.inLake || 0,
            px: -tz,
            pz: tx,
            leftW,
            rightW,
            ovW,
          });
        }
      }

      const fn = frames.length;
      const auditFrames = [];

      // 3-vertex V-draped cross-section [left, center, right]:
      //  - Center sits strictly in [ty + 6m, ty + 24m] above the valley riverbed
      //  - Left/right outer glow edges follow the canyon slopes cleanly above ground -> zero dark cliff slices / gaps
      for (let i = 0; i < fn; i++) {
        const f = frames[i];
        const lx = f.x - f.px * f.leftW;
        const lz = f.z - f.pz * f.leftW;
        const rx = f.x + f.px * f.rightW;
        const rz = f.z + f.pz * f.rightW;

        const terrC = this.terrain.sampleMeshHeight(f.x, f.z, true);
        const ylCore = this.terrain.sampleMeshHeight(f.x - f.px * f.leftW * 0.28, f.z - f.pz * f.leftW * 0.28, true);
        const yrCore = this.terrain.sampleMeshHeight(f.x + f.px * f.rightW * 0.28, f.z + f.pz * f.rightW * 0.28, true);
        const ylMid = this.terrain.sampleMeshHeight(f.x - f.px * f.leftW * 0.62, f.z - f.pz * f.leftW * 0.62, true);
        const yrMid = this.terrain.sampleMeshHeight(f.x + f.px * f.rightW * 0.62, f.z + f.pz * f.rightW * 0.62, true);
        const ylEdge = this.terrain.sampleMeshHeight(lx, lz, true);
        const yrEdge = this.terrain.sampleMeshHeight(rx, rz, true);

        const leftY = Math.max(f.y, ylCore + 6.0, ylMid + 5.0, ylEdge + 4.0);
        const rightY = Math.max(f.y, yrCore + 6.0, yrMid + 5.0, yrEdge + 4.0);

        // Interpolated height of ribbon surface at core bank (u = 0.28 from center toward edge)
        const ribAtCoreL = f.y + 0.28 * (leftY - f.y);
        const ribAtCoreR = f.y + 0.28 * (rightY - f.y);

        auditFrames.push({
          x: f.x,
          z: f.z,
          km: f.km,
          centerY: f.y,
          terrY: terrC,
          minClearance: Math.min(f.y - terrC, ribAtCoreL - ylCore + 4.0, ribAtCoreR - yrCore + 4.0),
        });

        // Smoothly dissolve thin river line inside flat reservoirs so lakes read as flat water
        const lakeFade = 1.0 - THREE.MathUtils.smoothstep(f.inLake || 0, 0.08, 0.72);
        const frameAlpha = opacityScale * lakeFade;
        const ovS = f.ovW || f.leftW;

        if (useSub5) {
          const lmx = f.x - f.px * f.leftW * 0.5;
          const lmz = f.z - f.pz * f.leftW * 0.5;
          const rmx = f.x + f.px * f.rightW * 0.5;
          const rmz = f.z + f.pz * f.rightW * 0.5;
          const yLM = Math.max(f.y, this.terrain.sampleMeshHeight(lmx, lmz, true) + 5.5, ylCore + 5.5);
          const yRM = Math.max(f.y, this.terrain.sampleMeshHeight(rmx, rmz, true) + 5.5, yrCore + 5.5);
          const yL5 = Math.max(yLM, ylEdge + 4.8);
          const yR5 = Math.max(yRM, yrEdge + 4.8);
          allPositions.push(lx, yL5, lz, lmx, yLM, lmz, f.x, f.y, f.z, rmx, yRM, rmz, rx, yR5, rz);
          allSideOffsets.push(
            -f.px * ovS, 0.0, -f.pz * ovS,
            -f.px * ovS * 0.5, 0.0, -f.pz * ovS * 0.5,
            0.0, 0.0, 0.0,
            f.px * ovS * 0.5, 0.0, f.pz * ovS * 0.5,
            f.px * ovS, 0.0, f.pz * ovS
          );
          allUvs.push(0.0, f.km, 0.25, f.km, 0.5, f.km, 0.75, f.km, 1.0, f.km);
          for (let k = 0; k < 5; k++) {
            allColors.push(col.r, col.g, col.b, frameAlpha);
          }
        } else {
          // Push 3 vertices per frame: left (u=0), center (u=0.5), right (u=1)
          allPositions.push(lx, leftY, lz, f.x, f.y, f.z, rx, rightY, rz);
          allSideOffsets.push(
            -f.px * f.leftW, 0.0, -f.pz * f.leftW,
            0.0, 0.0, 0.0,
            f.px * f.rightW, 0.0, f.pz * f.rightW
          );
          allUvs.push(0.0, f.km, 0.5, f.km, 1.0, f.km);
          allColors.push(
            col.r, col.g, col.b, frameAlpha,
            col.r, col.g, col.b, frameAlpha,
            col.r, col.g, col.b, frameAlpha
          );
        }
      }
      this.ribbonAuditCenters[river.id] = auditFrames;

      const strideV = useSub5 ? 5 : 3;
      for (let i = 0; i < fn - 1; i++) {
        const b0 = vertexOffset + i * strideV;
        const b1 = vertexOffset + (i + 1) * strideV;
        for (let s = 0; s < strideV - 1; s++) {
          allIndices.push(b0 + s, b1 + s, b0 + s + 1, b0 + s + 1, b1 + s, b1 + s + 1);
        }
      }
      vertexOffset += fn * strideV;
    }

    if (!allPositions.length) return null;

    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(allPositions, 3));
    geom.setAttribute("aSideOffset", new THREE.Float32BufferAttribute(allSideOffsets, 3));
    geom.setAttribute("uv", new THREE.Float32BufferAttribute(allUvs, 2));
    geom.setAttribute("aColor", new THREE.Float32BufferAttribute(allColors, 4));
    geom.setIndex(allIndices);
    geom.computeBoundingSphere();

    return new THREE.Mesh(geom, this.riverMaterial);
  }

  _buildWaterBodies() {
    const list = this.reachData.waterBodies?.waterBodies || [];
    if (!list.length) return;

    const vScale = this.terrain.verticalScale || 1.0;
    const waterMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uniforms.uTime,
        uCamPos: this.uniforms.uCamPos,
      },
      transparent: true,
      depthWrite: true,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uCamPos;
        varying vec3 vWorldPos;

        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }

        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        void main() {
          vec3 V = normalize(uCamPos - vWorldPos);
          vec2 p = vWorldPos.xz * 0.0042;
          // Organic multi-octave alpine-lake water variation (no grid-like sine stripes)
          float n1 = vnoise(p + vec2(uTime * 0.045, -uTime * 0.032));
          float n2 = vnoise(p * 2.4 + vec2(-uTime * 0.07, uTime * 0.055));
          float n3 = vnoise(p * 5.8 + vec2(uTime * 0.11, uTime * 0.08));
          float ripple = n1 * 0.50 + n2 * 0.32 + n3 * 0.18;

          // Gentle surface normal perturbation for subtle sunlight sheen
          vec3 N = normalize(vec3((n2 - 0.5) * 0.075, 1.0, (n3 - 0.5) * 0.075));
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);

          // Natural mountain glacial reservoir palette (deep emerald-teal to sunlit jade-blue)
          vec3 deepEmerald = vec3(0.035, 0.25, 0.33);
          vec3 glacialTeal = vec3(0.065, 0.44, 0.53);
          vec3 skySheen = vec3(0.56, 0.81, 0.90);

          vec3 col = mix(deepEmerald, glacialTeal, 0.35 + 0.50 * ripple);
          col = mix(col, skySheen, fresnel * 0.44);

          vec3 L = normalize(vec3(-0.08, 0.94, 0.33));
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), 72.0) * (0.24 + 0.25 * ripple);
          col += vec3(0.90, 0.97, 1.0) * spec;

          gl_FragColor = vec4(col, 0.95);
        }
      `,
    });

    const seaFadeRange = this.reachData.region.seaMouthFadeLatRange || null;
    const seaFadeZ = seaFadeRange
      ? new THREE.Vector2(
          this.projector.lonLatToXZ(this.reachData.region.projection.centerLon, seaFadeRange[0]).z,
          this.projector.lonLatToXZ(this.reachData.region.projection.centerLon, seaFadeRange[1]).z
        )
      : new THREE.Vector2(1e9, 2e9);

    const seaFadeEllip = this.reachData.region.seaMouthFadeEllipsoid || null;
    const seaFadeCenter = seaFadeEllip
      ? (() => {
          const p = this.projector.lonLatToXZ(seaFadeEllip.centerLon, seaFadeEllip.centerLat);
          return new THREE.Vector2(p.x, p.z);
        })()
      : new THREE.Vector2(0.0, -1e9);
    const seaFadeRadii = seaFadeEllip
      ? new THREE.Vector4(
          seaFadeEllip.rxInnerM,
          seaFadeEllip.rxOuterM,
          seaFadeEllip.rzInnerM,
          seaFadeEllip.rzOuterM
        )
      : new THREE.Vector4(1e9, 2e9, 1e9, 2e9);

    const seaTaperRange = this.reachData.region.seaLevelTaperLatRange || null;
    const seaTaperZ = seaTaperRange
      ? [
          this.projector.lonLatToXZ(this.reachData.region.projection.centerLon, seaTaperRange[0]).z,
          this.projector.lonLatToXZ(this.reachData.region.projection.centerLon, seaTaperRange[1]).z,
        ]
      : null;

    const seaMinLift = this.reachData.region.seaLevelMinLiftM || 2.2;
    const effectiveLiftAtZ = (baseLift, z) => {
      if (!seaTaperZ) return baseLift;
      const t = THREE.MathUtils.clamp((z - seaTaperZ[0]) / Math.max(1.0, seaTaperZ[1] - seaTaperZ[0]), 0.0, 1.0);
      return THREE.MathUtils.lerp(baseLift, seaMinLift, t * t * (3.0 - 2.0 * t));
    };

    const createDrapedWaterMat = (writeDepth) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.uniforms.uTime,
          uCamPos: this.uniforms.uCamPos,
          uSeaFadeZ: { value: seaFadeZ },
          uSeaFadeCenter: { value: seaFadeCenter },
          uSeaFadeRadii: { value: seaFadeRadii },
        },
        transparent: true,
        depthWrite: writeDepth,
        depthTest: true,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `
          attribute vec2 aChannelWeight;
          varying vec3 vWorldPos;
          varying vec2 vChannelWeight;
          void main() {
            vChannelWeight = aChannelWeight;
            vec4 wp = modelMatrix * vec4(position, 1.0);
            vWorldPos = wp.xyz;
            gl_Position = projectionMatrix * viewMatrix * wp;
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform vec3 uCamPos;
          uniform vec2 uSeaFadeZ;
          uniform vec2 uSeaFadeCenter;
          uniform vec4 uSeaFadeRadii;
          varying vec3 vWorldPos;
          varying vec2 vChannelWeight;

          float hash21(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }
          float vnoise(vec2 p) {
            vec2 i = floor(p), f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
              mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
              f.y
            );
          }

          void main() {
            // Animated downstream river current along draped water polygons
            vec2 flowDir = normalize(vec2(-0.62, 0.78));
            vec2 p = vWorldPos.xz * 0.0042 - flowDir * uTime * 0.42;
            float n1 = vnoise(p * 1.4);
            float n2 = vnoise(p * 3.1 + vec2(11.4, -7.2) + flowDir * uTime * 0.18);
            float ripple = 0.58 * n1 + 0.42 * n2;

            vec3 N = normalize(vec3((n1 - 0.5) * 0.15, 1.0, (n2 - 0.5) * 0.15));
            vec3 V = normalize(uCamPos - vWorldPos);
            float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

            // Per-channel water palettes (main river = pale silver-white, canal = blue, side channel = green)
            float wBlue = clamp(vChannelWeight.x, 0.0, 1.0);
            float wGreen = clamp(vChannelWeight.y, 0.0, 1.0);
            float wSum = max(1.0, wBlue + wGreen);
            wBlue /= wSum;
            wGreen /= wSum;
            float wWhite = max(0.0, 1.0 - wBlue - wGreen);

            vec3 baseCol =
              vec3(0.74, 0.80, 0.87) * wWhite +
              vec3(0.10, 0.46, 0.84) * wBlue +
              vec3(0.07, 0.56, 0.30) * wGreen;
            vec3 sunlitCol =
              vec3(0.90, 0.94, 0.98) * wWhite +
              vec3(0.24, 0.72, 0.98) * wBlue +
              vec3(0.16, 0.82, 0.45) * wGreen;
            vec3 sheenCol =
              vec3(0.98, 0.99, 1.00) * wWhite +
              vec3(0.76, 0.92, 1.00) * wBlue +
              vec3(0.68, 0.97, 0.80) * wGreen;

            vec3 col = mix(baseCol, sunlitCol, 0.34 + 0.56 * ripple);
            col = mix(col, sheenCol, fresnel * 0.42);

            vec3 L = normalize(vec3(-0.08, 0.94, 0.33));
            vec3 H = normalize(L + V);
            float spec = pow(max(dot(N, H), 0.0), 56.0) * (0.18 + 0.24 * ripple);
            col += vec3(0.96, 0.98, 1.0) * spec;

            float seaFade = 1.0 - smoothstep(uSeaFadeZ.x, uSeaFadeZ.y, vWorldPos.z);
            // Optional smooth radial/elliptical fade south of the estuary mouth so no polygon side edge ever shows in open sea
            if (vWorldPos.z > uSeaFadeCenter.y && uSeaFadeRadii.y < 1e8) {
              vec2 dp = vWorldPos.xz - uSeaFadeCenter;
              float rIn = length(vec2(dp.x / max(1.0, uSeaFadeRadii.x), max(0.0, dp.y) / max(1.0, uSeaFadeRadii.z)));
              float rOut = length(vec2(dp.x / max(1.0, uSeaFadeRadii.y), max(0.0, dp.y) / max(1.0, uSeaFadeRadii.w)));
              float tRadial = rIn <= 1.0 ? 0.0 : clamp((rIn - 1.0) / max(0.001, rIn - rOut), 0.0, 1.0);
              seaFade = min(seaFade, 1.0 - smoothstep(0.0, 1.0, tRadial));
            }
            if (seaFade < 0.01) discard;
            gl_FragColor = vec4(col, 0.92 * seaFade);
          }
        `,
      });

    // Draped OSM water polygons & approximate-width gap-fill ribbons
    // Opt-in seaWaterNoDepthWrite disables MSAA internal triangle edge depth-rejection on wide translucent estuary polygons
    const drapedRiverMat = createDrapedWaterMat(!this.reachData.region.seaWaterNoDepthWrite);
    const drapedRiverFillMat = createDrapedWaterMat(false);

    // Precompute world-space channel polylines for colour-only classification of connected OSM water multipolygons
    const toWorldChain = (rid) => {
      const rv = (this.riversData?.rivers || []).find((r) => r.id === rid);
      if (!rv || !rv.points || rv.points.length < 2) return [];
      return rv.points.map((pt) => this.projector.lonLatToXZ(pt[0], pt[1]));
    };
    const mainChain = toWorldChain("indus");
    const blueChains = [];
    const sideGreenChain = [];

    const minDistToChain = (px, pz, chain) => {
      let best = Infinity;
      for (let i = 0; i < chain.length - 1; i++) {
        const ax = chain[i].x;
        const az = chain[i].z;
        const dx = chain[i + 1].x - ax;
        const dz = chain[i + 1].z - az;
        const l2 = dx * dx + dz * dz;
        const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0;
        const d = Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
        if (d < best) best = d;
      }
      return best;
    };

    const classifyWaterVertex = (x, z, wbKind, isApproxFill) => {
      if (isApproxFill) return [0.0, 0.0]; // Main river gap-fill ribbon: always silver-white
      if (wbKind === "canal") return [1.0, 0.0]; // Standalone OSM canal polygon: always blue
      if (!mainChain.length || (!blueChains.length && !sideGreenChain.length)) return [0.0, 0.0];

      const dMain = minDistToChain(x, z, mainChain);
      let dBlue = Infinity;
      for (const bc of blueChains) {
        const d = minDistToChain(x, z, bc);
        if (d < dBlue) dBlue = d;
      }
      const dGreen = sideGreenChain.length ? minDistToChain(x, z, sideGreenChain) : Infinity;

      if (dBlue < 165.0 && dBlue < dMain * 0.85 && dMain > 55.0) {
        return [1.0, 0.0];
      }
      if (dGreen < 200.0 && dGreen < dMain * 0.80 && dMain > 95.0) {
        return [0.0, 1.0];
      }
      // Main river -> pale silver-white
      return [0.0, 0.0];
    };

    const subdivideAndDrape = (srcGeom, maxEdgeM = 135.0, liftM = 5.5, wbKind = "river", isApproxFill = false) => {
      const posAttr = srcGeom.getAttribute("position");
      const idxAttr = srcGeom.getIndex();
      let verts = [];
      for (let i = 0; i < posAttr.count; i++) {
        verts.push([posAttr.getX(i), posAttr.getZ(i)]);
      }
      let tris = [];
      if (idxAttr) {
        for (let i = 0; i < idxAttr.count; i += 3) {
          tris.push([idxAttr.getX(i), idxAttr.getX(i + 1), idxAttr.getX(i + 2)]);
        }
      } else {
        for (let i = 0; i < posAttr.count; i += 3) {
          tris.push([i, i + 1, i + 2]);
        }
      }

      // 3-pass longest-edge midpoint subdivision so large braided polygons hug terrain & colour transitions smoothly
      for (let pass = 0; pass < 3; pass++) {
        const nextTris = [];
        const midCache = new Map();
        const getMid = (a, b) => {
          const key = a < b ? `${a}_${b}` : `${b}_${a}`;
          if (midCache.has(key)) return midCache.get(key);
          const idx = verts.length;
          verts.push([(verts[a][0] + verts[b][0]) * 0.5, (verts[a][1] + verts[b][1]) * 0.5]);
          midCache.set(key, idx);
          return idx;
        };
        let splitAny = false;
        for (const [i0, i1, i2] of tris) {
          const d01 = Math.hypot(verts[i1][0] - verts[i0][0], verts[i1][1] - verts[i0][1]);
          const d12 = Math.hypot(verts[i2][0] - verts[i1][0], verts[i2][1] - verts[i1][1]);
          const d20 = Math.hypot(verts[i0][0] - verts[i2][0], verts[i0][1] - verts[i2][1]);
          const maxD = Math.max(d01, d12, d20);
          if (maxD > maxEdgeM) {
            splitAny = true;
            if (d01 >= d12 && d01 >= d20) {
              const m = getMid(i0, i1);
              nextTris.push([i0, m, i2], [m, i1, i2]);
            } else if (d12 >= d01 && d12 >= d20) {
              const m = getMid(i1, i2);
              nextTris.push([i0, i1, m], [i0, m, i2]);
            } else {
              const m = getMid(i2, i0);
              nextTris.push([i0, i1, m], [m, i1, i2]);
            }
          } else {
            nextTris.push([i0, i1, i2]);
          }
        }
        tris = nextTris;
        if (!splitAny) break;
      }

      const outPos = new Float32Array(verts.length * 3);
      const outWeights = new Float32Array(verts.length * 2);
      for (let i = 0; i < verts.length; i++) {
        const x = verts[i][0];
        const z = verts[i][1];
        const y = this.terrain.sampleMeshHeight(x, z, true) + effectiveLiftAtZ(liftM, z);
        outPos[i * 3] = x;
        outPos[i * 3 + 1] = y;
        outPos[i * 3 + 2] = z;
        const [wB, wG] = classifyWaterVertex(x, z, wbKind, isApproxFill);
        outWeights[i * 2] = wB;
        outWeights[i * 2 + 1] = wG;
      }
      const outIdx = new Uint32Array(tris.length * 3);
      for (let i = 0; i < tris.length; i++) {
        outIdx[i * 3] = tris[i][0];
        outIdx[i * 3 + 1] = tris[i][1];
        outIdx[i * 3 + 2] = tris[i][2];
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(outPos, 3));
      g.setAttribute("aChannelWeight", new THREE.BufferAttribute(outWeights, 2));
      g.setIndex(new THREE.BufferAttribute(outIdx, 1));
      g.computeBoundingSphere();
      return g;
    };

    const buildCenterlineStripGeom = (centerlineLL, halfWidthM = 38.0, liftM = 4.6, isCanal = false) => {
      const worldPts = centerlineLL.map((p) => this.projector.lonLatToXZ(p[0], p[1]));
      const n = worldPts.length;
      if (n < 2) return null;
      const pos = [];
      const weights = [];
      const idx = [];
      const wBlue = isCanal ? 1.0 : 0.0;
      for (let i = 0; i < n; i++) {
        const curr = worldPts[i];
        const prev = worldPts[Math.max(0, i - 1)];
        const next = worldPts[Math.min(n - 1, i + 1)];
        let tx = next.x - prev.x;
        let tz = next.z - prev.z;
        const tl = Math.hypot(tx, tz) || 1.0;
        tx /= tl;
        tz /= tl;
        const px = -tz;
        const pz = tx;
        const lx = curr.x - px * halfWidthM;
        const lz = curr.z - pz * halfWidthM;
        const rx = curr.x + px * halfWidthM;
        const rz = curr.z + pz * halfWidthM;
        const yL = this.terrain.sampleMeshHeight(lx, lz, true) + effectiveLiftAtZ(liftM, lz);
        const yC = this.terrain.sampleMeshHeight(curr.x, curr.z, true) + effectiveLiftAtZ(liftM, curr.z);
        const yR = this.terrain.sampleMeshHeight(rx, rz, true) + effectiveLiftAtZ(liftM, rz);
        pos.push(lx, yL, lz, curr.x, yC, curr.z, rx, yR, rz);
        weights.push(wBlue, 0, wBlue, 0, wBlue, 0);
        if (i < n - 1) {
          const b0 = i * 3;
          const b1 = (i + 1) * 3;
          idx.push(b0, b1, b0 + 1, b0 + 1, b1, b1 + 1);
          idx.push(b0 + 1, b1 + 1, b0 + 2, b0 + 2, b1 + 1, b1 + 2);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute("aChannelWeight", new THREE.Float32BufferAttribute(weights, 2));
      g.setIndex(idx);
      g.computeBoundingSphere();
      return g;
    };

    const waterLiftBase = this.reachData.region.waterLiftM || 5.6;
    const waterFillLiftBase = this.reachData.region.waterFillLiftM || 4.6;
    const isLargePlains = waterLiftBase > 15.0;

    for (const wb of list) {
      if (wb.mode === "masked_draped" && wb.maskFile && Array.isArray(wb.bbox) && wb.bbox.length === 4) {
        const [lon0, lat0, lon1, lat1] = wb.bbox;
        const nw = this.projector.lonLatToXZ(lon0, lat1);
        const se = this.projector.lonLatToXZ(lon1, lat0);
        const segX = Math.max(8, wb.segX || 96);
        const segZ = Math.max(8, wb.segZ || 160);
        const vCount = (segX + 1) * (segZ + 1);
        const pos = new Float32Array(vCount * 3);
        const uvs = new Float32Array(vCount * 2);
        let pIdx = 0;
        let uvIdx = 0;
        for (let iz = 0; iz <= segZ; iz++) {
          const tz = iz / segZ;
          const z = nw.z + tz * (se.z - nw.z);
          const v = 1.0 - tz;
          for (let ix = 0; ix <= segX; ix++) {
            const tx = ix / segX;
            const x = nw.x + tx * (se.x - nw.x);
            const y = this.terrain.sampleMeshHeight(x, z, true) + effectiveLiftAtZ(waterLiftBase, z);
            pos[pIdx++] = x;
            pos[pIdx++] = y;
            pos[pIdx++] = z;
            uvs[uvIdx++] = tx;
            uvs[uvIdx++] = v;
          }
        }
        const indices = new Uint32Array(segX * segZ * 6);
        let ii = 0;
        const stride = segX + 1;
        for (let iz = 0; iz < segZ; iz++) {
          for (let ix = 0; ix < segX; ix++) {
            const a = iz * stride + ix;
            const b = a + 1;
            const c = a + stride;
            const d = c + 1;
            indices[ii++] = a;
            indices[ii++] = c;
            indices[ii++] = b;
            indices[ii++] = b;
            indices[ii++] = c;
            indices[ii++] = d;
          }
        }
        const gridGeom = new THREE.BufferGeometry();
        gridGeom.setAttribute("position", new THREE.BufferAttribute(pos, 3));
        gridGeom.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
        gridGeom.setIndex(new THREE.BufferAttribute(indices, 1));
        gridGeom.computeBoundingSphere();

        const maskTex = new THREE.TextureLoader().load(`${this.reachData.baseDir}/${wb.maskFile}`);
        maskTex.wrapS = THREE.ClampToEdgeWrapping;
        maskTex.wrapT = THREE.ClampToEdgeWrapping;
        maskTex.minFilter = THREE.LinearMipmapLinearFilter;
        maskTex.magFilter = THREE.LinearFilter;
        maskTex.colorSpace = THREE.NoColorSpace;
        this._extraTextures.push(maskTex);

        const maskedMat = new THREE.ShaderMaterial({
          uniforms: {
            uTime: this.uniforms.uTime,
            uCamPos: this.uniforms.uCamPos,
            uSeaFadeZ: { value: seaFadeZ },
            uSeaFadeCenter: { value: seaFadeCenter },
            uSeaFadeRadii: { value: seaFadeRadii },
            uMaskMap: { value: maskTex },
          },
          transparent: true,
          depthWrite: false,
          depthTest: true,
          polygonOffset: true,
          polygonOffsetFactor: -3,
          polygonOffsetUnits: -3,
          side: THREE.DoubleSide,
          vertexShader: /* glsl */ `
            varying vec3 vWorldPos;
            varying vec2 vMaskUv;
            void main() {
              vMaskUv = uv;
              vec4 wp = modelMatrix * vec4(position, 1.0);
              vWorldPos = wp.xyz;
              gl_Position = projectionMatrix * viewMatrix * wp;
            }
          `,
          fragmentShader: /* glsl */ `
            uniform float uTime;
            uniform vec3 uCamPos;
            uniform vec2 uSeaFadeZ;
            uniform vec2 uSeaFadeCenter;
            uniform vec4 uSeaFadeRadii;
            uniform sampler2D uMaskMap;
            varying vec3 vWorldPos;
            varying vec2 vMaskUv;

            float hash21(vec2 p) {
              p = fract(p * vec2(123.34, 456.21));
              p += dot(p, p + 45.32);
              return fract(p.x * p.y);
            }
            float vnoise(vec2 p) {
              vec2 i = floor(p), f = fract(p);
              f = f * f * (3.0 - 2.0 * f);
              return mix(
                mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
                mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
                f.y
              );
            }

            void main() {
              float maskA = texture2D(uMaskMap, vMaskUv).r;
              if (maskA < 0.02) discard;

              vec2 flowDir = normalize(vec2(-0.62, 0.78));
              vec2 p = vWorldPos.xz * 0.0042 - flowDir * uTime * 0.42;
              float n1 = vnoise(p * 1.4);
              float n2 = vnoise(p * 3.1 + vec2(11.4, -7.2) + flowDir * uTime * 0.18);
              float ripple = 0.58 * n1 + 0.42 * n2;

              vec3 N = normalize(vec3((n1 - 0.5) * 0.15, 1.0, (n2 - 0.5) * 0.15));
              vec3 V = normalize(uCamPos - vWorldPos);
              float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

              vec3 baseCol = vec3(0.74, 0.80, 0.87);
              vec3 sunlitCol = vec3(0.90, 0.94, 0.98);
              vec3 sheenCol = vec3(0.98, 0.99, 1.00);

              vec3 col = mix(baseCol, sunlitCol, 0.34 + 0.56 * ripple);
              col = mix(col, sheenCol, fresnel * 0.42);

              vec3 L = normalize(vec3(-0.08, 0.94, 0.33));
              vec3 H = normalize(L + V);
              float spec = pow(max(dot(N, H), 0.0), 56.0) * (0.18 + 0.24 * ripple);
              col += vec3(0.96, 0.98, 1.0) * spec;

              float seaFade = 1.0 - smoothstep(uSeaFadeZ.x, uSeaFadeZ.y, vWorldPos.z);
              if (vWorldPos.z > uSeaFadeCenter.y && uSeaFadeRadii.y < 1e8) {
                vec2 dp = vWorldPos.xz - uSeaFadeCenter;
                float rIn = length(vec2(dp.x / max(1.0, uSeaFadeRadii.x), max(0.0, dp.y) / max(1.0, uSeaFadeRadii.z)));
                float rOut = length(vec2(dp.x / max(1.0, uSeaFadeRadii.y), max(0.0, dp.y) / max(1.0, uSeaFadeRadii.w)));
                float tRadial = rIn <= 1.0 ? 0.0 : clamp((rIn - 1.0) / max(0.001, rIn - rOut), 0.0, 1.0);
                seaFade = min(seaFade, 1.0 - smoothstep(0.0, 1.0, tRadial));
              }
              float alpha = 0.92 * seaFade * maskA;
              if (alpha < 0.01) discard;
              gl_FragColor = vec4(col, alpha);
            }
          `,
        });

        const mesh = new THREE.Mesh(gridGeom, maskedMat);
        mesh.renderOrder = 2;
        this.group.add(mesh);
        continue;
      }

      if (wb.mode === "draped" && wb.approximateWidth && Array.isArray(wb.centerline) && wb.centerline.length >= 2) {
        const halfW = (wb.widthMeters || 76) * 0.5;
        const isCanal = wb.kind === "canal";
        const stripGeom = buildCenterlineStripGeom(wb.centerline, halfW, isCanal ? waterLiftBase + 0.8 : waterFillLiftBase, isCanal);
        if (stripGeom) {
          const mesh = new THREE.Mesh(stripGeom, drapedRiverFillMat);
          mesh.renderOrder = 3;
          this.group.add(mesh);
        }
        continue;
      }

      const pts = wb.points;
      if (!pts || pts.length < 4) continue;
      const shape = new THREE.Shape();
      for (let i = 0; i < pts.length; i++) {
        const { x, z } = this.projector.lonLatToXZ(pts[i][0], pts[i][1]);
        // Shape lives in XY; rotating -PI/2 around X maps (x, y, 0) -> (x, 0, -y), so pass y = -z!
        if (i === 0) shape.moveTo(x, -z);
        else shape.lineTo(x, -z);
      }
      shape.closePath();

      // Add real OSM braided island cutouts as Shape holes
      if (Array.isArray(wb.holes) && wb.holes.length) {
        for (const hole of wb.holes) {
          if (!hole || hole.length < 4) continue;
          const hPath = new THREE.Path();
          for (let i = 0; i < hole.length; i++) {
            const { x, z } = this.projector.lonLatToXZ(hole[i][0], hole[i][1]);
            if (i === 0) hPath.moveTo(x, -z);
            else hPath.lineTo(x, -z);
          }
          hPath.closePath();
          shape.holes.push(hPath);
        }
      }

      const rawGeom = new THREE.ShapeGeometry(shape, 1);
      rawGeom.rotateX(-Math.PI / 2);

      if (wb.mode === "draped") {
        const isFill = Boolean(wb.approximateWidth);
        const isCanal = wb.kind === "canal";
        const liftM = isCanal ? waterLiftBase + 0.8 : isFill ? waterFillLiftBase : waterLiftBase;
        const maxEdge = isLargePlains ? 450.0 : isFill ? 90.0 : 95.0;
        const drapedGeom = subdivideAndDrape(rawGeom, maxEdge, liftM, wb.kind || "river", isFill);
        rawGeom.dispose();
        const mat = isFill ? drapedRiverFillMat : drapedRiverMat;
        const mesh = new THREE.Mesh(drapedGeom, mat);
        mesh.renderOrder = isCanal ? 3 : isFill ? 3 : 2;
        this.group.add(mesh);
      } else {
        const ySurf = wb.elevationM * vScale + 5.5;
        rawGeom.translate(0, ySurf, 0);
        rawGeom.computeBoundingSphere();
        const mesh = new THREE.Mesh(rawGeom, waterMat);
        mesh.renderOrder = 2;
        this.group.add(mesh);
      }
    }
  }

  _buildBarrageStructures() {
    const structs = this.riversData.structures || [];
    if (!structs.length) return;

    const deckMat = new THREE.MeshBasicMaterial({ color: 0xf59e0b, side: THREE.DoubleSide });
    const wallMat = new THREE.MeshBasicMaterial({ color: 0x334155, side: THREE.DoubleSide });
    const greyTopMat = new THREE.MeshBasicMaterial({ color: 0xbac4d0, side: THREE.DoubleSide });
    const greySideMat = new THREE.MeshBasicMaterial({ color: 0x738091, side: THREE.DoubleSide });

    const vScale = this.terrain.verticalScale || 1.0;

    for (const st of structs) {
      const pts = st.points;
      if (!pts || pts.length < 2) continue;

      if (st.solidWall && pts.length >= 4) {
        const shape = new THREE.Shape();
        const ringXZ = [];
        for (let i = 0; i < pts.length; i++) {
          const { x, z } = this.projector.lonLatToXZ(pts[i][0], pts[i][1]);
          ringXZ.push({ x, z });
          if (i === 0) shape.moveTo(x, -z);
          else shape.lineTo(x, -z);
        }
        shape.closePath();

        const yCrest = (st.crestElevationM || 476.0) * vScale;
        const topGeom = new THREE.ShapeGeometry(shape, 1);
        topGeom.rotateX(-Math.PI / 2);
        topGeom.translate(0, yCrest, 0);
        topGeom.computeBoundingSphere();
        const topMesh = new THREE.Mesh(topGeom, greyTopMat);
        topMesh.renderOrder = 5;
        this.group.add(topMesh);

        const wPos = [];
        const wIdx = [];
        for (let i = 0; i < ringXZ.length; i++) {
          const c = ringXZ[i];
          const gY = this.terrain.sampleMeshHeight(c.x, c.z, true);
          const yTop = Math.max(yCrest, gY + 6.0);
          const yBot = Math.min(gY - 12.0, yCrest - 35.0);
          wPos.push(c.x, yTop, c.z, c.x, yBot, c.z);
          if (i < ringXZ.length - 1) {
            const b0 = i * 2;
            const b1 = (i + 1) * 2;
            wIdx.push(b0, b1, b0 + 1, b0 + 1, b1, b1 + 1);
          }
        }
        const sideGeom = new THREE.BufferGeometry();
        sideGeom.setAttribute("position", new THREE.Float32BufferAttribute(wPos, 3));
        sideGeom.setIndex(wIdx);
        sideGeom.computeBoundingSphere();
        const sideMesh = new THREE.Mesh(sideGeom, greySideMat);
        sideMesh.renderOrder = 4;
        this.group.add(sideMesh);
        continue;
      }
      const halfW = st.halfWidthM || 16.0;
      const heightM = st.heightM || 18.0;

      const worldPts = pts.map((p) => {
        const { x, z } = this.projector.lonLatToXZ(p[0], p[1]);
        const y = this.terrain.sampleMeshHeight(x, z, true);
        return { x, y, z };
      });

      const topPos = [];
      const topIdx = [];
      const sidePos = [];
      const sideIdx = [];

      for (let i = 0; i < worldPts.length; i++) {
        const curr = worldPts[i];
        const prev = worldPts[Math.max(0, i - 1)];
        const next = worldPts[Math.min(worldPts.length - 1, i + 1)];
        let tx = next.x - prev.x;
        let tz = next.z - prev.z;
        const tl = Math.hypot(tx, tz) || 1.0;
        tx /= tl;
        tz /= tl;
        const px = -tz;
        const pz = tx;

        const yTop = curr.y + heightM;
        const yBot = curr.y - 4.0;
        const lx = curr.x - px * halfW;
        const lz = curr.z - pz * halfW;
        const rx = curr.x + px * halfW;
        const rz = curr.z + pz * halfW;

        topPos.push(lx, yTop, lz, rx, yTop, rz);
        sidePos.push(lx, yTop, lz, lx, yBot, lz, rx, yTop, rz, rx, yBot, rz);

        if (i < worldPts.length - 1) {
          const b0 = i * 2;
          const b1 = (i + 1) * 2;
          topIdx.push(b0, b1, b0 + 1, b0 + 1, b1, b1 + 1);
          const s0 = i * 4;
          const s1 = (i + 1) * 4;
          sideIdx.push(s0, s1, s0 + 1, s0 + 1, s1, s1 + 1);
          sideIdx.push(s0 + 2, s0 + 3, s1 + 2, s0 + 3, s1 + 3, s1 + 2);
        }
      }

      const topGeom = new THREE.BufferGeometry();
      topGeom.setAttribute("position", new THREE.Float32BufferAttribute(topPos, 3));
      topGeom.setIndex(topIdx);
      const topMesh = new THREE.Mesh(topGeom, deckMat);
      topMesh.renderOrder = 5;
      this.group.add(topMesh);

      const sideGeom = new THREE.BufferGeometry();
      sideGeom.setAttribute("position", new THREE.Float32BufferAttribute(sidePos, 3));
      sideGeom.setIndex(sideIdx);
      const sideMesh = new THREE.Mesh(sideGeom, wallMat);
      sideMesh.renderOrder = 4;
      this.group.add(sideMesh);
    }
  }

  _buildGlacierOutline() {
    const rings = this.glaciersData?.glaciers || [];
    if (!rings.length) return;

    const positions = [];
    for (const ring of rings) {
      const pts = ring.points;
      for (let i = 0; i < pts.length - 1; i++) {
        const p0 = this.projector.lonLatToXZ(pts[i][0], pts[i][1]);
        const p1 = this.projector.lonLatToXZ(pts[i + 1][0], pts[i + 1][1]);
        const y0 = this.terrain.sampleMeshHeight(p0.x, p0.z, true) + 26.0;
        const y1 = this.terrain.sampleMeshHeight(p1.x, p1.z, true) + 26.0;
        positions.push(p0.x, y0, p0.z, p1.x, y1, p1.z);
      }
    }

    if (!positions.length) return;
    const geom = new THREE.BufferGeometry();
    geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });
    this.glacierLine = new THREE.LineSegments(geom, mat);
    this.glacierLine.visible = this.showGlacierOutline;
    this.glacierLine.renderOrder = 2;
    this.group.add(this.glacierLine);
  }

  _buildConfluenceBeacons() {
    const list =
      Array.isArray(this.riversData.confluences) && this.riversData.confluences.length
        ? this.riversData.confluences
        : this.riversData.confluence
        ? [this.riversData.confluence]
        : [];

    if (!list.length) return;

    const sharedCoreGeom = new THREE.CircleGeometry(190, 28);
    sharedCoreGeom.rotateX(-Math.PI / 2);

    const sharedRingGeom = new THREE.RingGeometry(210, 305, 36);
    sharedRingGeom.rotateX(-Math.PI / 2);

    const sharedBeamGeom = new THREE.CylinderGeometry(28, 105, 1450, 14, 1, true);
    sharedBeamGeom.translate(0, 725, 0);

    for (const conf of list) {
      const { x, z } = this.projector.lonLatToXZ(conf.lon, conf.lat);
      const y = this.terrain.sampleMeshHeight(x, z, true) + 28.0;

      const accentHex = conf.joiningColor || "#fbbf24";
      const primaryHex = conf.primaryColor || "#38e8ff";
      const accentCol = new THREE.Color(accentHex);
      const primaryCol = new THREE.Color(primaryHex);

      const cGroup = new THREE.Group();
      cGroup.position.set(x, y, z);
      cGroup.renderOrder = 6;

      const coreMat = new THREE.MeshBasicMaterial({
        color: accentCol,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      cGroup.add(new THREE.Mesh(sharedCoreGeom, coreMat));

      const makeRing = (colObj) => {
        const m = new THREE.MeshBasicMaterial({
          color: colObj,
          transparent: true,
          opacity: 0.78,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        });
        return new THREE.Mesh(sharedRingGeom, m);
      };
      const ring1 = makeRing(accentCol);
      const ring2 = makeRing(primaryCol);
      cGroup.add(ring1);
      cGroup.add(ring2);

      const beamMat = new THREE.ShaderMaterial({
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        uniforms: {
          uBotColor: { value: accentCol },
          uTopColor: { value: primaryCol },
        },
        vertexShader: /* glsl */ `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform vec3 uBotColor;
          uniform vec3 uTopColor;
          varying vec2 vUv;
          void main() {
            float fade = pow(1.0 - vUv.y, 2.2);
            vec3 col = mix(uBotColor, uTopColor, vUv.y);
            gl_FragColor = vec4(col, fade * 0.52);
          }
        `,
      });
      cGroup.add(new THREE.Mesh(sharedBeamGeom, beamMat));

      this.group.add(cGroup);
      this.confluenceBeacons.push({ id: conf.id || conf.name, group: cGroup, ring1, ring2 });
    }
  }

  _createRiverGlowMaterial() {
    return new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      // NormalBlending eliminates harsh additive white blowout and spike overlap flares
      blending: THREE.NormalBlending,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        uniform float uViewBiasMax;
        attribute vec3 aSideOffset;
        attribute vec4 aColor;
        varying vec2 vUv;
        varying vec4 vColor;
        varying float vDist;

        void main() {
          vUv = uv;
          vColor = aColor;
          vec4 worldPos = modelMatrix * vec4(position, 1.0);

          vec3 toCam = cameraPosition - worldPos.xyz;
          float camDist = length(toCam);

          // Smoothly widen ALL rivers at medium/overview distances so main river and tributaries stay anti-aliased & readable,
          // while keeping exact crisp valley-floor width up close (< 10 km)
          float ovExpand =
            smoothstep(10000.0, 32000.0, camDist) * 0.42 +
            smoothstep(28000.0, 220000.0, camDist) * 1.90 +
            smoothstep(220000.0, 620000.0, camDist) * 1.15;
          worldPos.xz += aSideOffset.xz * ovExpand;

          // Gentle view-ray lift prevents edges from cutting into canyon slopes
          // while preserving true occlusion behind mountain ridges
          float dynMaxBias = mix(uViewBiasMax, 280.0, smoothstep(80000.0, 340000.0, camDist));
          float viewBias = clamp(camDist * 0.0028, 18.0, dynMaxBias);
          worldPos.xyz += (toCam / max(camDist, 1.0)) * viewBias;

          vec4 mvPos = viewMatrix * worldPos;
          vDist = -mvPos.z;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        varying vec2 vUv;
        varying vec4 vColor;
        varying float vDist;

        void main() {
          // Cross-section coordinate d in [0, 1] from center (0) to feathered edge (1)
          float d = abs(vUv.x - 0.5) * 2.0;

          // Keep river crisp up close, bold and high-contrast from overview
          float distBoost = clamp((vDist - 18000.0) / 110000.0, 0.0, 1.0);
          float flowWave = 0.5 + 0.5 * sin(vUv.y * 2.2 - uTime * 2.6);
          float shimmer = 0.94 + 0.09 * flowWave;

          vec3 baseCol = vColor.rgb;
          float isSilver = step(0.82, min(baseCol.r, min(baseCol.g, baseCol.b)));

          if (isSilver > 0.5) {
            // Silver-white Indus core with a genuinely THIN dark-blue edge + soft outer shadow:
            //  - Up close: sleek luminous silver-white stream framed by a delicate thin dark-blue edge (fades out by d=0.62)
            //  - On overview: bold silver-white ribbon with crisp thin dark-blue outline so it pops over snow and sand
            float coreEdge = mix(0.36, 0.48, distBoost);
            float rimOuter = mix(0.50, 0.74, distBoost);
            float shadOuter = mix(0.64, 0.96, distBoost);

            float core = 1.0 - smoothstep(coreEdge * 0.72, coreEdge, d);
            float blueRim =
              smoothstep(coreEdge * 0.80, coreEdge * 1.04, d) *
              (1.0 - smoothstep(rimOuter * 0.88, rimOuter, d));
            float outerShadow =
              smoothstep(coreEdge * 0.95, rimOuter, d) *
              (1.0 - smoothstep(rimOuter * 0.95, shadOuter, d));

            vec3 coreCol = vec3(0.96, 0.98, 1.00) * shimmer;
            vec3 darkBlueEdge = vec3(0.06, 0.17, 0.36);
            vec3 softShadow = vec3(0.03, 0.08, 0.16);

            vec3 edgeCol = mix(softShadow, darkBlueEdge, clamp(blueRim * 1.4, 0.0, 1.0));
            vec3 col = mix(edgeCol, coreCol, core);

            float rimAlpha = blueRim * mix(0.52, 0.90, distBoost);
            float shadAlpha = outerShadow * mix(0.16, 0.36, distBoost);
            float alpha = clamp(max(core * 0.97, max(rimAlpha, shadAlpha)) * vColor.a, 0.0, 0.98);
            alpha *= (1.0 - smoothstep(shadOuter * 0.82, shadOuter, d));
            if (alpha < 0.01) discard;
            gl_FragColor = vec4(col, alpha);
            return;
          }

          // Colored tributaries: vivid core with a subtle dark shadow casing so pale/yellow lines read clearly on overview
          float coreWidth = mix(0.28, 0.56, distBoost);
          float core = 1.0 - smoothstep(coreWidth * 0.38, coreWidth, d);
          float softGlow = exp(-d * d * mix(5.2, 2.7, distBoost));
          float tribShadow =
            smoothstep(coreWidth * 0.85, coreWidth * 1.18, d) *
            (1.0 - smoothstep(0.78, 0.98, d));

          vec3 coreCol = mix(baseCol, vec3(0.97, 0.99, 1.0), mix(0.28, 0.34, distBoost));
          vec3 col = mix(baseCol * 0.90, coreCol, core) * shimmer;
          col = mix(col, vec3(0.04, 0.09, 0.18), tribShadow * mix(0.22, 0.62, distBoost));

          float alpha = clamp(
            (core * mix(0.90, 0.98, distBoost) + softGlow * mix(0.36, 0.50, distBoost) + tribShadow * mix(0.18, 0.52, distBoost)) * vColor.a,
            0.0,
            0.97
          );
          alpha *= (1.0 - smoothstep(0.82, 1.0, d));

          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
  }

  _createOverviewFadeRibbonMaterial(fadeNearM, fadeFarM) {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: this.uniforms.uTime,
        uViewBiasMax: this.uniforms.uViewBiasMax,
        uFadeNear: { value: fadeNearM },
        uFadeFar: { value: fadeFarM },
      },
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
      depthTest: true,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        uniform float uViewBiasMax;
        attribute vec4 aColor;
        varying vec2 vUv;
        varying vec4 vColor;
        varying float vDist;
        void main() {
          vUv = uv;
          vColor = aColor;
          vec4 worldPos = modelMatrix * vec4(position, 1.0);
          vec3 toCam = cameraPosition - worldPos.xyz;
          float camDist = length(toCam);
          float viewBias = clamp(camDist * 0.0022, 24.0, uViewBiasMax);
          worldPos.xyz += (toCam / max(camDist, 1.0)) * viewBias;
          vec4 mvPos = viewMatrix * worldPos;
          vDist = -mvPos.z;
          gl_Position = projectionMatrix * mvPos;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uFadeNear;
        uniform float uFadeFar;
        varying vec2 vUv;
        varying vec4 vColor;
        varying float vDist;
        void main() {
          float ovMask = smoothstep(uFadeNear, uFadeFar, vDist);
          if (ovMask < 0.01) discard;
          float d = abs(vUv.x - 0.5) * 2.0;
          float core = 1.0 - smoothstep(0.22, 0.72, d);
          float soft = exp(-d * d * 2.6);
          float flow = 0.94 + 0.08 * (0.5 + 0.5 * sin(vUv.y * 0.9 - uTime * 2.0));
          vec3 col = mix(vColor.rgb * 0.94, vec3(0.96, 0.98, 1.0), core * 0.45) * flow;
          float alpha = clamp((core * 0.92 + soft * 0.45) * ovMask * vColor.a, 0.0, 0.94);
          alpha *= (1.0 - smoothstep(0.78, 1.0, d));
          if (alpha < 0.01) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
    });
  }

  disposeMeshes() {
    this.ribbonAuditCenters = {};
    for (const child of [...this.group.children]) {
      this.group.remove(child);
      if (child.geometry) child.geometry.dispose();
      if (child.material && child.material !== this.riverMaterial) child.material.dispose();
    }
    if (this._extraTextures) {
      for (const tex of this._extraTextures) tex.dispose();
      this._extraTextures = [];
    }
    this.mainRiversMesh = null;
    this.tributariesMesh = null;
    this.glacierLine = null;
    this.confluenceBeacons = [];
  }

  dispose() {
    this.disposeMeshes();
    this.riverMaterial.dispose();
    this.scene.remove(this.group);
  }
}
