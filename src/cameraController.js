/**
 * Camera Controller:
 *  - Smooth damped OrbitControls + WASD / Arrow + Q/E free-fly with ground clearance
 *  - Continuous "Fly the River" autopilot along the active reach's mainstem
 *  - Guided River Tour autopilot: flies down the active main river and pauses for ~4 seconds
 *    at each key milestone and confluence.
 *  - Interactive 2D River Elevation Profile canvas scrubber
 */

import * as THREE from "../vendor/three/three.module.min.js";
import { OrbitControls } from "../vendor/three/OrbitControls.js";

const DEFAULT_MILESTONES = [
  { km: 0.0, label: "Start" },
];

export class CameraController {
  constructor(camera, domElement, terrain, reachData, onFlightStateChange = () => {}) {
    this.camera = camera;
    this.domElement = domElement;
    this.terrain = terrain;
    this.reachData = reachData;
    this.projector = reachData.projector;
    this.onFlightStateChange = onFlightStateChange;

    this.controls = new OrbitControls(camera, domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.065;
    this.controls.screenSpacePanning = false;
    this.controls.minDistance = 900;
    this.controls.maxDistance = reachData.region.maxOrbitDistanceM || 240000;
    this.controls.maxPolarAngle = Math.PI * 0.488;
    this.controls.zoomSpeed = 1.05;
    this.controls.rotateSpeed = 0.72;
    this.controls.panSpeed = 0.85;

    this._onControlsStart = () => {
      if (this.flight.playing) {
        this.pauseRiverFlight();
      }
      this.tween = null;
    };
    this.controls.addEventListener("start", this._onControlsStart);

    this.keys = new Set();
    this._bindKeyboard();

    this.tween = null;
    this.langMode = "en";
    this.milestones = reachData.rivers.milestones || DEFAULT_MILESTONES;

    const confluences = reachData.rivers.confluences || [];
    const lastConf = confluences.length ? confluences[confluences.length - 1] : reachData.rivers.confluence;

    this.flight = {
      playing: false,
      mode: "river", // "river" | "tour"
      progress: 0.0,
      speedMultiplier: 1.0,
      baseDurationSec: reachData.region.flyDurationSec || (reachData.region.tour ? 44.0 : 76.0),
      totalKm: reachData.rivers.totalRouteKm || 450.0,
      confluenceKm: lastConf?.riverKm ?? 9999,
      upperRiverName: reachData.rivers.primaryRiverName || "Indus River",
      lowerRiverName: reachData.rivers.primaryRiverName || "Indus River",
      samples: [],
      camCurve: null,
      lookCurve: null,
      // Guided River Tour state
      tourStops: [],
      nextStopIdx: 0,
      pausingAtStop: null,
      pauseRemainingSec: 0.0,
      pauseTotalSec: 4.2,
      currentPauseTotalSec: 4.2,
      pauseEntryCamPos: null,
      pauseEntryLookPos: null,
      orbitDriftRad: 0.0,
      focusedConfluence: null,
      focusedExtraStop: null,
      riverFlightCompleted: false,
      canResumeRiverFlight: false,
    };

    this.buildRiverFlightPath();
  }

  _bindKeyboard() {
    this._onKeyDown = (e) => {
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT")) return;
      this.keys.add(e.code);
      if (e.code === "Escape" && this.flight.playing) {
        this.pauseRiverFlight();
      }
    };
    this._onKeyUp = (e) => this.keys.delete(e.code);
    this._onBlur = () => this.keys.clear();

    window.addEventListener("keydown", this._onKeyDown);
    window.addEventListener("keyup", this._onKeyUp);
    window.addEventListener("blur", this._onBlur);
  }

  buildRiverFlightPath() {
    const riversById = new Map(this.reachData.rivers.rivers.map((r) => [r.id, r]));
    const pathIds = this.reachData.rivers.flyPathRivers || ["indus"];
    const r0 = riversById.get(pathIds[0]);
    const r1 = pathIds[1] ? riversById.get(pathIds[1]) : null;
    if (!r0) return;

    const r0Pts = r0.displayPoints || r0.points;
    const r1Pts = r1 ? (r1.displayPoints || r1.points) : null;
    const maxKm = this.flight.totalKm + 2.5;
    const rawChain = [...r0Pts];
    if (r1Pts) {
      for (let i = 1; i < r1Pts.length; i++) {
        rawChain.push(r1Pts[i]);
        if (r1Pts[i][3] >= maxKm) break;
      }
    }

    const stepKm = this.reachData.region.flyStepKm || 0.6;
    const uniformPts = [];
    let nextKm = 0.0;
    for (let i = 0; i < rawChain.length; i++) {
      const p = rawChain[i];
      if (p[3] >= nextKm || i === rawChain.length - 1) {
        const { x, z } = this.projector.lonLatToXZ(p[0], p[1]);
        const y = this.terrain.sampleMeshHeight(x, z, true);
        uniformPts.push({ lon: p[0], lat: p[1], eleM: p[2], km: p[3], x, y, z });
        nextKm += stepKm;
      }
    }

    this.flight.samples = uniformPts;
    const n = uniformPts.length;
    if (n < 6) return;

    const smoothAxis = uniformPts.map((_, idx) => {
      let sx = 0, sy = 0, sz = 0, count = 0;
      const win = 6;
      for (let k = -win; k <= win; k++) {
        const j = Math.min(Math.max(0, idx + k), n - 1);
        sx += uniformPts[j].x;
        sy += uniformPts[j].y;
        sz += uniformPts[j].z;
        count++;
      }
      return new THREE.Vector3(sx / count, sy / count, sz / count);
    });

    const camNodes = [];
    const lookNodes = [];

    for (let i = 0; i < n; i++) {
      const curr = smoothAxis[i];
      const lookIdx = Math.min(n - 1, i + 7);
      const backIdx = Math.max(0, i - 6);

      const lookPt = smoothAxis[lookIdx].clone();
      lookPt.y += 125.0;
      lookNodes.push(lookPt);

      const upstream = smoothAxis[backIdx];
      let dx = upstream.x - lookPt.x;
      let dz = upstream.z - lookPt.z;
      const dLen = Math.hypot(dx, dz) || 1.0;
      dx /= dLen;
      dz /= dLen;

      const camBackM = this.reachData.region.flyCamBackM || 4000.0;
      const camHeightM = this.reachData.region.flyCamHeightM || 1650.0;
      const camX = curr.x + dx * camBackM;
      const camZ = curr.z + dz * camBackM;

      let maxRidgeY = curr.y;
      for (const [ox, oz] of [[0, 0], [500, 0], [-500, 0], [0, 500], [0, -500]]) {
        maxRidgeY = Math.max(maxRidgeY, this.terrain.sampleMeshHeight(camX + ox, camZ + oz, true));
      }

      const desiredY = Math.max(curr.y + camHeightM, maxRidgeY + 500.0);
      camNodes.push(new THREE.Vector3(camX, desiredY, camZ));
    }

    for (let pass = 0; pass < 3; pass++) {
      const copyY = camNodes.map((v) => v.y);
      for (let i = 1; i < n - 1; i++) {
        camNodes[i].y = Math.max(
          copyY[i] * 0.5 + (copyY[i - 1] + copyY[i + 1]) * 0.25,
          this.terrain.sampleMeshHeight(camNodes[i].x, camNodes[i].z, true) + 380.0
        );
      }
    }

    this.flight.camCurve = new THREE.CatmullRomCurve3(camNodes, false, "centripetal", 0.5);
    this.flight.lookCurve = new THREE.CatmullRomCurve3(lookNodes, false, "centripetal", 0.5);

    // Compute exact normalized spline progress t in [0, 1] for each tour stop
    const maxSampleKm = uniformPts[n - 1].km || 1.0;
    const rawStops = this.reachData.region.tour?.stops || [];
    this.flight.tourStops = rawStops.map((stop) => {
      // Find closest sample index by riverKm
      let bestIdx = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < n; i++) {
        const d = Math.abs(uniformPts[i].km - stop.riverKm);
        if (d < bestDiff) {
          bestDiff = d;
          bestIdx = i;
        }
      }
      const { x, z } = this.projector.lonLatToXZ(stop.lon, stop.lat);
      const y = this.terrain.sampleMeshHeight(x, z, true);
      const off = stop.camOffsetKm || [-5.6, 4.6, 5.8];
      const vantagePos = new THREE.Vector3(
        x + off[0] * 1000.0,
        y + off[1] * 1000.0,
        z + off[2] * 1000.0
      );
      const vg = this.terrain.sampleMeshHeight(vantagePos.x, vantagePos.z, true) + 300.0;
      if (vantagePos.y < vg) vantagePos.y = vg;
      return {
        ...stop,
        t: bestIdx / Math.max(1, n - 1),
        maxSampleKm,
        worldTarget: new THREE.Vector3(x, y + 60, z),
        vantagePos,
      };
    });
  }

  startRiverFlight(restart = false) {
    if (!this.flight.camCurve) return;
    this.flight.mode = "river";
    this.flight.pausingAtStop = null;
    this.flight.focusedConfluence = null;
    this.flight.focusedExtraStop = null;
    this.flight.focusedStopStage = null;
    this.flight.riverFlightCompleted = false;
    this.flight.canResumeRiverFlight = false;
    this.flight.pauseRemainingSec = 0;
    if (restart || this.flight.progress >= 0.96) {
      this.flight.progress = 0.0;
    }
    this.tween = null;
    this.flight.playing = true;
    // Preload the first (and second) stop's detail image BEFORE the tour reaches it!
    this._preloadUpcomingTourStop(this.flight.nextStopIdx);
    this._preloadUpcomingTourStop(this.flight.nextStopIdx + 1);
    this._applyFlightPose(this.flight.progress);
    this.onFlightStateChange(this.flight);
  }

  _preloadUpcomingTourStop(stopIdx) {
    if (stopIdx >= 0 && stopIdx < this.flight.tourStops.length && this.terrain?.preloadDetailPatch) {
      this.terrain.preloadDetailPatch(this.flight.tourStops[stopIdx].id);
    }
  }

  startRiverTour(restart = true) {
    if (!this.flight.camCurve || !this.flight.tourStops.length) return;
    this.flight.mode = "tour";
    this.flight.pausingAtStop = null;
    this.flight.focusedConfluence = null;
    this.flight.focusedExtraStop = null;
    this.flight.focusedStopStage = null;
    this.flight.riverFlightCompleted = false;
    this.flight.canResumeRiverFlight = false;
    this.flight.pauseRemainingSec = 0;
    this.flight.orbitDriftRad = 0;

    if (restart || this.flight.progress >= this.flight.tourStops[this.flight.tourStops.length - 1].t - 0.002) {
      // Begin slightly upstream of Stop #1 so we fly cleanly into the first stop
      const firstT = this.flight.tourStops[0].t;
      const approachOff = this.reachData.region.tourApproachOffset ?? 0.015;
      this.flight.progress = Math.max(0.0, firstT - approachOff);
      this.flight.nextStopIdx = 0;
    } else {
      // Resume toward the next upcoming stop downstream of current progress
      const idx = this.flight.tourStops.findIndex((s) => s.t > this.flight.progress + 0.002);
      this.flight.nextStopIdx = idx === -1 ? this.flight.tourStops.length : idx;
    }

    this.tween = null;
    this.flight.playing = true;
    this._preloadUpcomingTourStop(this.flight.nextStopIdx);
    this._preloadUpcomingTourStop(this.flight.nextStopIdx + 1);
    this._applyFlightPose(this.flight.progress);
    this.onFlightStateChange(this.flight);
  }

  toggleRiverTour() {
    if (this.flight.playing && this.flight.mode === "tour") {
      this.pauseRiverFlight();
    } else {
      const shouldRestart =
        this.flight.mode !== "tour" ||
        (this.flight.tourStops.length > 0 &&
          this.flight.nextStopIdx >= this.flight.tourStops.length &&
          !this.flight.pausingAtStop);
      this.startRiverTour(shouldRestart);
    }
  }

  pauseRiverFlight() {
    const wasPlayingRiver = this.flight.playing && this.flight.mode === "river";
    this.flight.playing = false;
    this.flight.canResumeRiverFlight =
      wasPlayingRiver && !this.flight.riverFlightCompleted && this.flight.progress < 0.96;
    this.onFlightStateChange(this.flight);
  }

  toggleRiverFlight() {
    if (this.flight.playing && this.flight.mode === "river") {
      this.pauseRiverFlight();
    } else {
      // Only resume if Fly the River itself was paused; after any tour ends/stops, start fresh from 0 km
      const shouldRestart = !this.flight.canResumeRiverFlight || this.flight.mode !== "river";
      this.startRiverFlight(shouldRestart);
    }
  }

  scrubRiverFlight(progress01) {
    if (!this.flight.camCurve) return;
    this.tween = null;
    this.flight.pausingAtStop = null;
    this.flight.focusedConfluence = null;
    this.flight.focusedExtraStop = null;
    this.flight.focusedStopStage = null;
    this.flight.pauseRemainingSec = 0;
    this.flight.progress = THREE.MathUtils.clamp(progress01, 0.0, 1.0);
    this.flight.canResumeRiverFlight = this.flight.mode === "river" && this.flight.progress < 0.96;
    if (this.flight.mode === "tour" && this.flight.tourStops.length) {
      const idx = this.flight.tourStops.findIndex((s) => s.t >= this.flight.progress - 0.001);
      this.flight.nextStopIdx = idx === -1 ? this.flight.tourStops.length : idx;
    }
    this._applyFlightPose(this.flight.progress);
    this.onFlightStateChange(this.flight);
  }

  /**
   * Synchronize bottom elevation profile slider, river km, and elevation readout
   * to a clicked main-river confluence without overriding the active camera tween.
   */
  syncSliderToConfluence(conf) {
    const samples = this.flight.samples;
    if (!conf || !samples.length) return;
    const targetKm = conf.riverKm;
    if (typeof targetKm !== "number") {
      if (typeof conf.parentTotalKm === "number") {
        this.flight.pausingAtStop = null;
        this.flight.focusedExtraStop = null;
        this.flight.focusedStopStage = null;
        this.flight.focusedConfluence = conf;
        this.onFlightStateChange(this.flight);
      }
      return;
    }

    let bestIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < samples.length; i++) {
      const d = Math.abs(samples[i].km - targetKm);
      if (d < bestDiff) {
        bestDiff = d;
        bestIdx = i;
      }
    }
    this.flight.progress = bestIdx / Math.max(1, samples.length - 1);
    this.flight.pausingAtStop = null;
    this.flight.focusedExtraStop = null;
    this.flight.focusedStopStage = null;
    this.flight.focusedConfluence = conf;
    this.onFlightStateChange(this.flight);
  }

  setFlightSpeed(mult) {
    this.flight.speedMultiplier = mult;
  }

  _applyFlightPose(t, pausedStop = null, driftRad = 0.0) {
    const clamped = THREE.MathUtils.clamp(t, 0.0, 1.0);
    const camPos = this.flight.camCurve.getPoint(clamped);
    const lookPos = this.flight.lookCurve.getPoint(clamped);

    if (pausedStop && pausedStop.vantagePos) {
      // Smoothly glide from river-spline entry pose to the unobstructed confluence vantage,
      // hold cleanly on the landmark with subtle orbit drift, then ease back to the spline
      const dur = this.flight.currentPauseTotalSec || this.flight.pauseTotalSec;
      const elapsed = dur - this.flight.pauseRemainingSec;
      const inT = THREE.MathUtils.smoothstep(elapsed, 0.0, 0.95);
      const outT =
        this.flight.nextStopIdx >= this.flight.tourStops.length
          ? 1.0
          : 1.0 - THREE.MathUtils.smoothstep(elapsed, dur - 0.65, dur);
      const blend = inT * outT;

      const vPos = pausedStop.vantagePos.clone();
      if (driftRad !== 0.0) {
        const off = vPos.clone().sub(pausedStop.worldTarget);
        const cosA = Math.cos(driftRad);
        const sinA = Math.sin(driftRad);
        vPos.x = pausedStop.worldTarget.x + (off.x * cosA - off.z * sinA);
        vPos.z = pausedStop.worldTarget.z + (off.x * sinA + off.z * cosA);
      }

      const baseCam = this.flight.pauseEntryCamPos || camPos;
      const baseLook = this.flight.pauseEntryLookPos || lookPos;
      camPos.lerpVectors(baseCam, vPos, blend);
      lookPos.lerpVectors(baseLook, pausedStop.worldTarget, blend);
    }

    if (clamped > 0.82 && !pausedStop && this.reachData.region.wideEndView) {
      // Wide panoramic end-of-flight view looking ahead down the valley
      const wev = this.reachData.region.wideEndView;
      const endBlend = THREE.MathUtils.smoothstep(clamped, 0.82, 1.0);
      const wideCamXZ = this.projector.lonLatToXZ(wev.camLon, wev.camLat);
      const wideLookXZ = this.projector.lonLatToXZ(wev.lookLon, wev.lookLat);
      const wideCamPos = new THREE.Vector3(wideCamXZ.x, wev.camAltM, wideCamXZ.z);
      const wideLookPos = new THREE.Vector3(wideLookXZ.x, wev.lookAltM, wideLookXZ.z);
      camPos.lerp(wideCamPos, endBlend);
      lookPos.lerp(wideLookPos, endBlend);
    }

    const minGroundClear = this.reachData.region.flyMinGroundM || 270.0;
    const minGround = this.terrain.sampleMeshHeight(camPos.x, camPos.z, true) + minGroundClear;
    if (camPos.y < minGround) camPos.y = minGround;

    this.camera.position.copy(camPos);
    this.controls.target.copy(lookPos);
  }

  getFlightTelemetry() {
    const samples = this.flight.samples;
    if (!samples.length) {
      return {
        km: 0,
        totalKm: 200,
        eleM: 3500,
        riverName: this.flight.upperRiverName,
        stage: "Ready",
        activeStopId: null,
      };
    }

    const idx = Math.min(samples.length - 1, Math.floor(this.flight.progress * (samples.length - 1)));
    const s = samples[idx];
    let riverName =
      s.km < this.flight.confluenceKm - 0.3 ? this.flight.upperRiverName : this.flight.lowerRiverName;
    const segs = this.reachData.rivers.flyRiverSegments;
    if (Array.isArray(segs) && segs.length) {
      for (const seg of segs) {
        if (s.km <= seg.maxKm) {
          riverName = seg.name;
          break;
        }
      }
    }

    const tidalKm = this.reachData.region.tidalFromKm;
    const fmtStopEle = (eleM, km, forceTidal) => {
      if (forceTidal || (typeof tidalKm === "number" && km >= tidalKm)) {
        if (this.langMode === "hi") return "समुद्र तल के पास";
        if (this.langMode === "both") return "near sea level / समुद्र तल के पास";
        return "near sea level";
      }
      return `${Math.round(eleM)} m`;
    };

    if (this.flight.pausingAtStop) {
      const ps = this.flight.pausingAtStop;
      const totalStops = this.flight.tourStops.length || 5;
      const rName = ps.joiningRiver ? `${ps.primaryRiver} + ${ps.joiningRiver}` : ps.primaryRiver;
      const isTidal = Boolean(ps.isTidal || (typeof tidalKm === "number" && ps.riverKm >= tidalKm));
      return {
        km: ps.riverKm,
        totalKm: samples[samples.length - 1].km,
        eleM: ps.elevationM,
        isTidal,
        riverName: rName,
        stage: `Stop ${ps.order}/${totalStops}: ${ps.name} (${fmtStopEle(ps.elevationM, ps.riverKm, isTidal)}) \u2014 Pausing ${Math.ceil(
          this.flight.pauseRemainingSec
        )}s`,
        activeStopId: ps.id,
        activeStopName: ps.name,
      };
    }

    if (this.flight.focusedExtraStop && !this.flight.playing) {
      const fe = this.flight.focusedExtraStop;
      const fmtBi = (en, hi) => {
        if (this.langMode === "hi" && hi) return hi;
        if (this.langMode === "both" && hi) return `${en} / ${hi}`;
        return en;
      };
      return {
        km: typeof fe.riverKm === "number" ? fe.riverKm : 0,
        totalKm: typeof fe.riverTotalKm === "number" ? fe.riverTotalKm : 0,
        eleM: typeof fe.elevationM === "number" ? fe.elevationM : s.eleM,
        isTidal: false,
        isClipped: Boolean(fe.isClipped),
        riverName: fmtBi(fe.riverName || fe.label, fe.riverNameHi),
        stage: fmtBi(fe.placeName || fe.label, fe.placeNameHi || fe.labelHi),
        activeStopId: fe.id || null,
        activeStopName: fe.placeName || fe.label || null,
      };
    }

    if (this.flight.focusedConfluence && !this.flight.playing) {
      const fc = this.flight.focusedConfluence;
      const isSecondary = typeof fc.riverKm !== "number" && typeof fc.parentTotalKm === "number";
      const kmVal = isSecondary ? fc.parentRiverKm : (fc.riverKm ?? s.km);
      const totVal = isSecondary ? fc.parentTotalKm : samples[samples.length - 1].km;
      const isTidal = Boolean(fc.isTidal || (typeof tidalKm === "number" && kmVal >= tidalKm));
      const shortRivers =
        fc.primaryRiver && fc.joiningRiver
          ? `${fc.primaryRiver} + ${fc.joiningRiver}`
          : fc.name;
      return {
        km: kmVal,
        totalKm: totVal,
        eleM: fc.elevationM,
        isTidal,
        isClipped: isSecondary ? Boolean(fc.parentIsClipped) : undefined,
        riverName: shortRivers,
        stage: /\bconfluence\b/i.test(fc.name) ? fc.name : `${fc.name} Confluence`,
        activeStopId: fc.id || null,
      };
    }

    if (this.flight.focusedStopStage && !this.flight.playing) {
      const fs = this.flight.focusedStopStage;
      return {
        km: typeof fs.riverKm === "number" ? fs.riverKm : s.km,
        totalKm: samples[samples.length - 1].km,
        eleM: typeof fs.elevationM === "number" ? fs.elevationM : s.eleM,
        riverName,
        stage: fs.stage,
        activeStopId: fs.id || null,
        activeStopName: fs.stage || null,
      };
    }

    let nearest = this.milestones[0];
    let bestD = Infinity;
    for (const m of this.milestones) {
      const d = Math.abs(s.km - m.km);
      if (d < bestD) {
        bestD = d;
        nearest = m;
      }
    }

    let stage = bestD < 8.5 ? `Near ${nearest.label}` : `${riverName} Valley`;
    if (this.flight.mode === "tour" && this.flight.playing && this.flight.nextStopIdx < this.flight.tourStops.length) {
      const upcoming = this.flight.tourStops[this.flight.nextStopIdx];
      const totalStops = this.flight.tourStops.length || 8;
      stage = `Flying to Stop ${upcoming.order}/${totalStops}: ${upcoming.name}`;
    }

    return {
      km: s.km,
      totalKm: samples[samples.length - 1].km,
      eleM: s.eleM,
      riverName,
      stage,
      activeStopId: null,
    };
  }

  flyToBookmark(bm, immediate = false) {
    if (!bm?.isExtraStop) {
      this.flight.focusedExtraStop = null;
    }
    this.flight.focusedStopStage = null;
    this.pauseRiverFlight();
    this.flight.canResumeRiverFlight = false;
    this.flight.pausingAtStop = null;
    const isPhone = window.innerWidth <= 720;
    const tLon = isPhone && bm.phoneTargetLon != null ? bm.phoneTargetLon : bm.targetLon;
    const tLat = isPhone && bm.phoneTargetLat != null ? bm.phoneTargetLat : bm.targetLat;
    const offKm = isPhone && bm.phoneCamOffsetKm ? bm.phoneCamOffsetKm : bm.camOffsetKm;
    const { x, z } = this.projector.lonLatToXZ(tLon, tLat);
    const y = this.terrain.sampleMeshHeight(x, z, true);

    const target = new THREE.Vector3(x, y, z);
    const camPos = new THREE.Vector3(
      x + offKm[0] * 1000.0,
      y + offKm[1] * 1000.0,
      z + offKm[2] * 1000.0
    );

    const groundY = this.terrain.sampleMeshHeight(camPos.x, camPos.z, true) + 260.0;
    if (camPos.y < groundY) camPos.y = groundY;

    if (immediate) {
      this.camera.position.copy(camPos);
      this.controls.target.copy(target);
      this.controls.update();
    } else {
      this._startTween(camPos, target, 1.3);
    }
  }

  flyToWorldPoint(worldPt, desiredDistM = 11000) {
    this.flight.focusedExtraStop = null;
    this.flight.focusedStopStage = null;
    this.pauseRiverFlight();
    this.flight.canResumeRiverFlight = false;
    this.flight.pausingAtStop = null;
    const target = worldPt.clone();

    const offset = this.camera.position.clone().sub(this.controls.target);
    offset.y = 0;
    if (offset.lengthSq() < 1.0) offset.set(-0.6, 0, 0.8);
    offset.normalize();

    const camPos = new THREE.Vector3(
      target.x + offset.x * desiredDistM * 0.82,
      target.y + desiredDistM * 0.58,
      target.z + offset.z * desiredDistM * 0.82
    );
    const groundY = this.terrain.sampleMeshHeight(camPos.x, camPos.z, true) + 250.0;
    if (camPos.y < groundY) camPos.y = groundY;

    this._startTween(camPos, target, 1.2);
  }

  /** Smoothly swing camera azimuth back to North-up (-Z forward) keeping current pitch & distance */
  alignNorthUp() {
    this.pauseRiverFlight();
    const target = this.controls.target.clone();
    const off = this.camera.position.clone().sub(target);
    const horiz = Math.hypot(off.x, off.z);
    const camPos = new THREE.Vector3(target.x, this.camera.position.y, target.z + Math.max(horiz, 1500));
    const groundY = this.terrain.sampleMeshHeight(camPos.x, camPos.z, true) + 250.0;
    if (camPos.y < groundY) camPos.y = groundY;
    this._startTween(camPos, target, 0.85);
  }

  _startTween(toPos, toTarget, durationSec = 1.25) {
    this.tween = {
      fromPos: this.camera.position.clone(),
      toPos: toPos.clone(),
      fromTarget: this.controls.target.clone(),
      toTarget: toTarget.clone(),
      elapsed: 0,
      duration: durationSec,
    };
  }

  update(dt) {
    if (this.flight.playing && this.flight.camCurve) {
      if (this.flight.mode === "tour" && this.flight.pausingAtStop) {
        // Hold camera at current stop for a few seconds with subtle hover drift
        this.flight.pauseRemainingSec -= dt;
        this.flight.orbitDriftRad += dt * 0.045;
        this._applyFlightPose(this.flight.progress, this.flight.pausingAtStop, this.flight.orbitDriftRad);

        if (this.flight.pauseRemainingSec <= 0) {
          const finishedLastStop = this.flight.nextStopIdx >= this.flight.tourStops.length;
          this.flight.pausingAtStop = null;
          this.flight.orbitDriftRad = 0;
          if (finishedLastStop) {
            this.flight.playing = false;
            this.flight.canResumeRiverFlight = false;
          }
          this.onFlightStateChange(this.flight);
        }
      } else {
        const step = (dt * this.flight.speedMultiplier) / this.flight.baseDurationSec;
        const nextProgress = this.flight.progress + step;

        if (
          this.flight.mode === "tour" &&
          this.flight.nextStopIdx < this.flight.tourStops.length &&
          nextProgress >= this.flight.tourStops[this.flight.nextStopIdx].t
        ) {
          const stop = this.flight.tourStops[this.flight.nextStopIdx];
          this.flight.progress = stop.t;
          this.flight.pausingAtStop = stop;
          const hasCallout = Boolean(stop.callout);
          const callDur = this.reachData.region.tour?.waitForStopCalloutOnScreen ? 6.2 : 5.0;
          const stopDur = hasCallout ? callDur : this.flight.pauseTotalSec;
          this.flight.currentPauseTotalSec = stopDur;
          this.flight.pauseRemainingSec = stopDur;
          this.flight.pauseEntryCamPos = this.camera.position.clone();
          this.flight.pauseEntryLookPos = this.controls.target.clone();
          this.flight.orbitDriftRad = 0;
          this.flight.nextStopIdx++;
          // Immediately preload the NEXT stop's detail imagery while pausing here
          this._preloadUpcomingTourStop(this.flight.nextStopIdx);
          this._applyFlightPose(stop.t, stop, 0);
          this.onFlightStateChange(this.flight);
        } else if (nextProgress >= 1.0) {
          this.flight.progress = 1.0;
          this.flight.playing = false;
          this.flight.canResumeRiverFlight = false;
          this.flight.riverFlightCompleted = this.flight.mode === "river";
          this._applyFlightPose(1.0);
          this.onFlightStateChange(this.flight);
        } else {
          this.flight.progress = nextProgress;
          this._applyFlightPose(this.flight.progress);
        }
      }
    } else if (this.tween) {
      this.tween.elapsed += dt;
      const u = Math.min(1.0, this.tween.elapsed / this.tween.duration);
      const ease = u < 0.5 ? 4 * u * u * u : 1 - Math.pow(-2 * u + 2, 3) / 2;
      this.camera.position.lerpVectors(this.tween.fromPos, this.tween.toPos, ease);
      this.controls.target.lerpVectors(this.tween.fromTarget, this.tween.toTarget, ease);
      if (u >= 1.0) this.tween = null;
    } else {
      this._handleKeyboardFly(dt);
    }

    const minCamY =
      this.terrain.sampleMeshHeight(this.camera.position.x, this.camera.position.z, true) + 95.0;
    if (this.camera.position.y < minCamY) {
      this.camera.position.y = minCamY;
    }

    this.controls.update();
  }

  _handleKeyboardFly(dt) {
    if (!this.keys.size) return;

    const orbitDist = this.camera.position.distanceTo(this.controls.target);
    const boost = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight") ? 2.6 : 1.0;
    const speed = THREE.MathUtils.clamp(orbitDist * 0.65, 2200, 48000) * boost * dt;

    const forward = new THREE.Vector3();
    this.camera.getWorldDirection(forward);
    forward.y = 0;
    if (forward.lengthSq() > 1e-5) forward.normalize();

    const right = new THREE.Vector3().crossVectors(forward, THREE.Object3D.DEFAULT_UP).normalize();
    const move = new THREE.Vector3();

    if (this.keys.has("KeyW") || this.keys.has("ArrowUp")) move.add(forward);
    if (this.keys.has("KeyS") || this.keys.has("ArrowDown")) move.sub(forward);
    if (this.keys.has("KeyD") || this.keys.has("ArrowRight")) move.add(right);
    if (this.keys.has("KeyA") || this.keys.has("ArrowLeft")) move.sub(right);
    if (this.keys.has("KeyE")) move.y += 0.75;
    if (this.keys.has("KeyQ")) move.y -= 0.75;

    if (move.lengthSq() > 0) {
      move.normalize().multiplyScalar(speed);
      this.camera.position.add(move);
      this.controls.target.add(move);
    }
  }

  drawElevationProfile(canvas) {
    const samples = this.flight.samples;
    if (!canvas || !samples.length) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(300, Math.floor(rect.width * dpr));
    const h = Math.max(44, Math.floor(rect.height * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);

    const autoScale = Boolean(this.reachData.region.profileAutoScale);
    const padL = 12 * dpr;
    const padR = 12 * dpr;
    const padT = (autoScale ? 8 : 13) * dpr;
    const padB = (autoScale ? 18 : 14) * dpr;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    const maxKm = samples[samples.length - 1].km || 1;
    let minEle;
    let maxEle;
    if (autoScale) {
      let lo = Infinity;
      let hi = -Infinity;
      for (const s of samples) {
        if (s.eleM < lo) lo = s.eleM;
        if (s.eleM > hi) hi = s.eleM;
      }
      const span = Math.max(10, hi - lo);
      minEle = Math.max(0, Math.floor(lo - span * 0.12));
      maxEle = Math.ceil(hi + span * 0.12);
    } else {
      minEle = Math.max(100, Math.floor(samples[samples.length - 1].eleM - 120));
      maxEle = Math.ceil(samples[0].eleM + 260);
    }

    const xOfKm = (km) => padL + (km / maxKm) * plotW;
    const yOfEle = (ele) => {
      const frac = (ele - minEle) / Math.max(autoScale ? 10 : 100, maxEle - minEle);
      const clamped = autoScale ? Math.max(0, Math.min(1, frac)) : frac;
      return padT + (1.0 - clamped) * plotH;
    };

    const grad = ctx.createLinearGradient(padL, 0, padL + plotW, 0);
    grad.addColorStop(0.0, "rgba(56, 232, 255, 0.28)");
    grad.addColorStop(0.5, "rgba(192, 132, 252, 0.22)");
    grad.addColorStop(1.0, "rgba(52, 211, 153, 0.28)");

    ctx.beginPath();
    ctx.moveTo(xOfKm(samples[0].km), padT + plotH);
    for (const s of samples) {
      ctx.lineTo(xOfKm(s.km), yOfEle(s.eleM));
    }
    ctx.lineTo(xOfKm(samples[samples.length - 1].km), padT + plotH);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < samples.length; i++) {
      const sx = xOfKm(samples[i].km);
      const sy = yOfEle(samples[i].eleM);
      if (i === 0) ctx.moveTo(sx, sy);
      else ctx.lineTo(sx, sy);
    }
    ctx.strokeStyle = "#38e8ff";
    ctx.lineWidth = 1.8 * dpr;
    ctx.stroke();

    const isNarrow = w / dpr < 560;
    ctx.font = `${Math.round((isNarrow ? 8.5 : 9.5) * dpr)}px Inter, Segoe UI, sans-serif`;
    ctx.textBaseline = "bottom";
    const labelGap = (isNarrow ? 8 : 6) * dpr;

    // Draw milestone tick lines first, and prepare label boxes
    const candidates = [];
    for (let i = 0; i < this.milestones.length; i++) {
      const m = this.milestones[i];
      const mx = xOfKm(Math.min(m.km, maxKm));
      const col = m.color || "rgba(255, 255, 255, 0.2)";

      ctx.strokeStyle = m.isConfluence ? col : "rgba(255, 255, 255, 0.16)";
      ctx.lineWidth = (m.isConfluence ? 1.6 : 1.0) * dpr;
      ctx.beginPath();
      ctx.moveTo(mx, padT - 2 * dpr);
      ctx.lineTo(mx, padT + plotH);
      ctx.stroke();

      if (isNarrow && m.hideOnNarrow) continue;

      const displayLabel = isNarrow && m.shortLabel ? m.shortLabel : m.label;
      const textW = ctx.measureText(displayLabel).width;
      let align = "center";
      let leftX = mx - textW / 2;
      let rightX = mx + textW / 2;
      if (i === 0 && !m.priority) {
        align = "left";
        leftX = mx;
        rightX = mx + textW;
      } else if (i === this.milestones.length - 1 && m.km >= maxKm - 18) {
        align = "right";
        leftX = mx - textW;
        rightX = mx;
      } else if (rightX > w - padR) {
        align = "right";
        leftX = w - padR - textW;
        rightX = w - padR;
      } else if (leftX < padL) {
        align = "left";
        leftX = padL;
        rightX = padL + textW;
      }
      candidates.push({
        i,
        m,
        mx,
        col,
        displayLabel,
        align,
        leftX,
        rightX,
        priority: m.priority || 0,
      });
    }

    const hasExplicitPriority = candidates.some((c) => c.priority > 0);
    if (hasExplicitPriority) {
      // Priority-first placement guarantees key endpoints never get crowded out on narrow phone screens
      const ordered = [...candidates].sort((a, b) => b.priority - a.priority || a.i - b.i);
      const placed = [];
      for (const c of ordered) {
        const reqGap = c.m.isConfluence && isNarrow ? 4 * dpr : labelGap;
        const collides = placed.some(
          (p) => !(c.rightX + reqGap <= p.leftX || c.leftX >= p.rightX + reqGap)
        );
        if (!collides && c.rightX <= w - padR + 2 * dpr) {
          ctx.fillStyle = c.m.isConfluence ? c.col : "rgba(205, 224, 244, 0.78)";
          ctx.textAlign = c.align;
          const drawX =
            c.align === "right" && c.rightX === w - padR
              ? w - padR
              : c.align === "left" && c.leftX === padL
              ? padL
              : c.mx;
          ctx.fillText(c.displayLabel, drawX, h - 1 * dpr);
          placed.push(c);
        }
      }
    } else {
      let lastLabelRight = -Infinity;
      for (const c of candidates) {
        const reqGap = c.m.isConfluence && isNarrow ? 3 * dpr : labelGap;
        if (c.leftX >= lastLabelRight + reqGap && c.rightX <= w - padR + 2 * dpr) {
          ctx.fillStyle = c.m.isConfluence ? c.col : "rgba(205, 224, 244, 0.78)";
          ctx.textAlign = c.align;
          ctx.fillText(
            c.displayLabel,
            c.align === "right" && c.rightX === w - padR ? w - padR : c.mx,
            h - 1 * dpr
          );
          lastLabelRight = c.rightX;
        }
      }
    }

    // Hide Indus playhead marker when viewing an off-Indus tributary waypoint (e.g. Kargil on Suru, Dras on Dras)
    if (!this.flight.focusedExtraStop) {
      const curIdx = Math.min(samples.length - 1, Math.floor(this.flight.progress * (samples.length - 1)));
      const cur = samples[curIdx];
      const px = xOfKm(cur.km);
      const py = yOfEle(cur.eleM);

      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.5 * dpr;
      ctx.beginPath();
      ctx.moveTo(px, padT - 3 * dpr);
      ctx.lineTo(px, padT + plotH);
      ctx.stroke();

      ctx.fillStyle = "#fbbf24";
      ctx.beginPath();
      ctx.arc(px, py, 4.2 * dpr, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "#08111e";
      ctx.lineWidth = 1.4 * dpr;
      ctx.stroke();
    }
  }

  dispose() {
    this.controls.removeEventListener("start", this._onControlsStart);
    this.controls.dispose();
    window.removeEventListener("keydown", this._onKeyDown);
    window.removeEventListener("keyup", this._onKeyUp);
    window.removeEventListener("blur", this._onBlur);
  }
}
