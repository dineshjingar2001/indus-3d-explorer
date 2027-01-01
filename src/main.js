/**
 * Main Application Entry — Indus 3D River Explorer.
 * Supports multi-reach switching, guided river tours with per-stop pauses,
 * confluence beacons & info cards, High Noon sun default (72 deg),
 * and Intel Iris Xe 60 FPS tuning.
 */

import * as THREE from "../vendor/three/three.module.min.js";
import { loadManifest, loadReachData } from "./dataLoader.js";
import { TerrainSystem } from "./terrain.js";
import { RiverSystem } from "./rivers.js";
import { LabelSystem } from "./labels.js";
import { CameraController } from "./cameraController.js";

const QUALITY_DPR = {
  balanced: 1.5,
  high: 2.0,
  saver: 1.0,
};

class IndusExplorerApp {
  constructor() {
    this.viewportEl = document.getElementById("viewport");
    this.labelsEl = document.getElementById("labels-layer");
    this.loadingOverlay = document.getElementById("loading-overlay");
    this.loadingBar = document.getElementById("loading-bar");
    this.loadingStatus = document.getElementById("loading-status");

    this.quality = "balanced";
    this.langMode = "en";
    this.scene = null;
    this.camera = null;
    this.renderer = null;

    this.manifest = null;
    this.activeReachId = null;
    this.reachData = null;
    this.terrain = null;
    this.rivers = null;
    this.labels = null;
    this.camCtrl = null;

    this.clock = new THREE.Clock();
    this.fpsFrames = 0;
    this.fpsAccum = 0;
    this.currentFps = 60;
    this.uiFrameCounter = 0;

    this.raycaster = new THREE.Raycaster();
    this.pointerNdc = new THREE.Vector2();
  }

  async init() {
    try {
      this._initThree();
      this._setProgress(10, "Reading Indus basin reach manifest...");
      this.manifest = await loadManifest();

      // Support ?reach=<id> URL query override
      const params = new URLSearchParams(window.location.search);
      const requestedId = params.get("reach") || this.manifest.defaultReach;
      const activeEntry =
        this.manifest.reaches.find((r) => r.id === requestedId && r.status === "active") ||
        this.manifest.reaches.find((r) => r.id === this.manifest.defaultReach) ||
        this.manifest.reaches[0];

      this._populateReachSelect(activeEntry.id);
      await this._loadReach(activeEntry);

      this._bindUI();
      this._onResize();
      window.addEventListener("resize", () => this._onResize());

      this._setProgress(100, "Ready — Entering Upper Indus Valley...");
      setTimeout(() => {
        this.loadingOverlay.classList.add("fade-out");
      }, 160);

      this.renderer.setAnimationLoop(() => this._animate());
    } catch (err) {
      console.error("Initialization error:", err);
      this.loadingStatus.textContent = `Error loading explorer: ${err.message}`;
      this.loadingStatus.style.color = "#f87171";
    }
  }

  _initThree() {
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x081322);

    this.camera = new THREE.PerspectiveCamera(
      46,
      window.innerWidth / window.innerHeight,
      160,
      420000
    );

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: "high-performance",
      stencil: false,
      depth: true,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, QUALITY_DPR[this.quality]));
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.viewportEl.appendChild(this.renderer.domElement);

    this._addSkyBackdrop();
  }

  _addSkyBackdrop() {
    const skyGeom = new THREE.SphereGeometry(380000, 24, 16);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          float h = clamp(vDir.y * 0.5 + 0.5, 0.0, 1.0);
          vec3 nadir = vec3(0.03, 0.06, 0.11);
          vec3 horizon = vec3(0.09, 0.18, 0.30);
          vec3 zenith = vec3(0.03, 0.06, 0.12);
          vec3 col = h < 0.5
            ? mix(nadir, horizon, smoothstep(0.32, 0.5, h))
            : mix(horizon, zenith, smoothstep(0.5, 0.88, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const sky = new THREE.Mesh(skyGeom, skyMat);
    sky.renderOrder = -10;
    this.skyMesh = sky;
    this.scene.add(sky);
  }

  _setProgress(pct, msg) {
    if (this.loadingBar) this.loadingBar.style.width = `${pct}%`;
    if (this.loadingStatus && msg) this.loadingStatus.textContent = msg;
  }

  _formatReachOptionText(r) {
    const en = r.nameEn || r.name;
    const hi = r.nameHi || "";
    if (this.langMode === "hi" && hi) return hi;
    if (this.langMode === "both" && hi) return `${en} / ${hi}`;
    return en;
  }

  _updateReachMenuLabels() {
    const sel = document.getElementById("reach-select");
    const disp = document.getElementById("reach-label-display");
    if (!sel || !this.manifest) return;
    for (const opt of sel.options) {
      const r = this.manifest.reaches.find((x) => x.id === opt.value);
      if (!r) continue;
      if (r.status !== "active") {
        opt.textContent = `${r.name} [Modular Slot]`;
      } else {
        opt.textContent = this._formatReachOptionText(r);
      }
    }
    const active = this.manifest.reaches.find((x) => x.id === (this.activeReachId || sel.value));
    if (disp && active) {
      const en = active.nameEn || active.name;
      const hi = active.nameHi || "";
      if (this.langMode === "hi" && hi) {
        disp.textContent = hi;
      } else if (this.langMode === "both" && hi) {
        disp.innerHTML = `<span>${en}</span><span class="reach-sep"> / </span><span class="reach-line-2">${hi}</span>`;
      } else {
        disp.textContent = en;
      }
    }
  }

  _populateReachSelect(selectedId) {
    const sel = document.getElementById("reach-select");
    sel.innerHTML = "";
    for (const r of this.manifest.reaches) {
      if (r.hiddenInMenu && r.id !== selectedId) continue;
      const opt = document.createElement("option");
      opt.value = r.id;
      if (r.status !== "active") {
        opt.disabled = true;
        opt.textContent = `${r.name} [Modular Slot]`;
      } else {
        opt.textContent = this._formatReachOptionText(r);
      }
      if (r.id === selectedId) opt.selected = true;
      sel.appendChild(opt);
    }
    this._updateReachMenuLabels();
  }

  _teardownCurrentReach() {
    if (this.camCtrl) {
      this.camCtrl.dispose();
      this.camCtrl = null;
    }
    if (this.labels) {
      this.labels.dispose();
      this.labels = null;
    }
    if (this.rivers) {
      this.rivers.dispose();
      this.rivers = null;
    }
    if (this.terrain) {
      this.terrain.dispose();
      this.terrain = null;
    }
    document.getElementById("inspector-card")?.classList.add("hidden");
  }

  async _loadReach(reachEntry) {
    this._teardownCurrentReach();
    this.activeReachId = reachEntry.id;

    this.reachData = await loadReachData(reachEntry.path, (pct, msg) => this._setProgress(pct, msg));

    this.terrain = new TerrainSystem(this.scene, this.renderer, this.reachData);
    await this.terrain.loadTextures(this.quality, (pct, msg) => this._setProgress(pct, msg));

    // Adjust camera far clip & sky dome cleanly for continental-scale reaches (existing 3 reaches stay 420 km)
    const camFar = this.reachData.region.cameraFarM || 420000;
    this.camera.far = camFar;
    this.camera.near = camFar > 600000 ? 350 : 160;
    this.camera.updateProjectionMatrix();
    if (this.skyMesh) {
      this.skyMesh.scale.setScalar(camFar / 420000);
    }

    // Apply reach default vertical scale (1.0x for mountain reaches, Nx for flat plains reaches)
    const exagSel = document.getElementById("exaggeration-select");
    const defaultExag = this.reachData.region.defaultVerticalScale || 1.0;
    if (exagSel) {
      exagSel.value = defaultExag.toFixed(1);
    }
    this.terrain.setVerticalScale(defaultExag);
    this._updateExagBadge(defaultExag);
    const sunAz = parseFloat(document.getElementById("sun-azimuth")?.value || "185");
    const sunEl = parseFloat(document.getElementById("sun-elevation")?.value || "72");
    this.terrain.setSunAngles(sunAz, sunEl);

    this._setProgress(88, "Constructing true-height 3D mountain terrain mesh...");
    this.terrain.buildGeometry();

    this._setProgress(93, "Draping glowing river channels & confluence beacons...");
    this.rivers = new RiverSystem(this.scene, this.terrain, this.reachData);
    this.rivers.showTributaries = document.getElementById("chk-tributaries")?.checked ?? true;
    this.rivers.showGlacierOutline = document.getElementById("chk-glacier-outline")?.checked ?? true;
    this.rivers.build();

    this._setProgress(97, "Indexing OSM landmarks & confluence cards...");
    this.labels = new LabelSystem(this.labelsEl, this.terrain, this.reachData, (entry) =>
      this._selectLandmark(entry)
    );
    this.labels.setLanguage(this.langMode);
    this.labels.refreshWorldElevations();

    this.camCtrl = new CameraController(
      this.camera,
      this.renderer.domElement,
      this.terrain,
      this.reachData,
      (flight) => this._syncFlightButtons(flight)
    );
    this.camCtrl.langMode = this.langMode;
    this.camCtrl.controls.addEventListener("start", () => this._hideRiverEndCallout());

    const overviewBm = this.reachData.region.cameraBookmarks[0];
    if (overviewBm) {
      this.camCtrl.flyToBookmark(overviewBm, true);
    }

    // Show or hide Tour button and update restart tooltip for active reach
    const btnTour = document.getElementById("btn-river-tour");
    if (this.reachData.region.tour) {
      btnTour.classList.remove("hidden");
      document.getElementById("tour-btn-label").textContent = this.reachData.region.tour.buttonLabel;
    } else {
      btnTour.classList.add("hidden");
    }
    const restartBtn = document.getElementById("btn-flight-restart");
    if (restartBtn) {
      restartBtn.title = this.reachData.region.restartLabel || "Restart at Nyoma (0 km)";
    }
    this._stopCalloutShownForStop = false;
    this._hideStopCallout();
    this._hideRiverEndCallout();

    this._populateRiverLegend();
    this._populateBookmarks();
    this._populateCredits();
    this._updateReachMenuLabels();
    this._updateImageryEditionUI();
    this._syncFlightButtons(this.camCtrl.flight);
    this.labels.updateSafeZones();
    this.camCtrl.drawElevationProfile(document.getElementById("profile-canvas"));
  }

  _populateRiverLegend() {
    const legendEl = document.getElementById("river-legend");
    const items = this.reachData.rivers.legend;
    if (!items || !items.length) {
      legendEl.classList.add("hidden");
      legendEl.innerHTML = "";
      return;
    }
    const hasClipped = items.some((it) => it.isClippedByMapEdge);
    legendEl.innerHTML =
      items
        .map((it) => {
          // Keep compact legend concise in 'both' mode so #filter-bar never overflows; allow opt-in bilingual main route label
          const dispName =
            this.langMode === "hi"
              ? it.nameHi || it.name
              : this.langMode === "both" && it.bilingualInLegend && it.nameHi
              ? `${it.name} / ${it.nameHi}`
              : it.name;
          const bilingTip = it.nameHi ? `${it.name} (${it.nameHi})` : it.name;
          const lenTxt = it.lengthLabel || (it.lengthKm ? `${it.lengthKm} km` : "");
          const clipTag = it.isClippedByMapEdge ? "*" : "";
          return `<button class="legend-item legend-btn" data-river-id="${it.riverId || ""}" title="${bilingTip}: ${lenTxt} — Click for river details"><span class="river-dot" style="background:${it.color};box-shadow:0 0 6px ${it.color}"></span>${dispName}${clipTag}</button>`;
        })
        .join("") +
      (hasClipped
        ? `<span class="legend-note" title="Rivers marked with * continue past the map edge; their length is labeled 'shown on this map'">*shown on map</span>`
        : "");
    legendEl.classList.remove("hidden");

    for (const btn of legendEl.querySelectorAll(".legend-btn")) {
      btn.addEventListener("click", () => {
        const rid = btn.dataset.riverId;
        const r = this.reachData.rivers.rivers.find((rv) => rv.id === rid);
        if (r) this._inspectRiver(r);
      });
    }
  }

  _inspectRiver(r) {
    const pts = r.displayPoints || r.points;
    const mid = pts[Math.floor(pts.length * 0.5)];
    const { x, z } = this.reachData.projector.lonLatToXZ(mid[0], mid[1]);
    const y = this.terrain.sampleMeshHeight(x, z, true);
    this._activeEntry = { worldPos: new THREE.Vector3(x, y, z) };

    const card = document.getElementById("inspector-card");
    document.getElementById("insp-badge").textContent = r.isClippedByMapEdge
      ? "RIVER \u2022 CUT BY MAP EDGE"
      : "RIVER \u2022 FULL REACH";
    document.getElementById("insp-title").textContent = r.name;
    document.getElementById("insp-subtitle").textContent = r.isClippedByMapEdge
      ? `Length: ${r.lengthKm} km shown on this map (continues beyond map edge)`
      : `Length: ${r.lengthKm} km (headwater to confluence within map)`;
    document.getElementById("insp-ele").textContent = `${Math.round(r.startElevationM).toLocaleString()} \u2192 ${Math.round(r.endElevationM).toLocaleString()} m`;
    document.getElementById("insp-coords").textContent = `${mid[1].toFixed(3)}\u00B0N, ${mid[0].toFixed(3)}\u00B0E`;
    document.getElementById("insp-tier").textContent = r.lengthLabel || `${r.lengthKm} km`;
    document.getElementById("insp-osm").textContent = "OpenStreetMap";
    card.classList.remove("hidden");
  }

  _populateBookmarks() {
    const bar = document.getElementById("bookmarks-bar");
    bar.innerHTML = "";
    for (const bm of this.reachData.region.cameraBookmarks) {
      const btn = document.createElement("button");
      btn.className = bm.isExtraStop ? "bookmark-btn bookmark-extra" : "bookmark-btn";
      btn.dataset.bmid = bm.id;
      btn.textContent = this.langMode === "hi" && bm.labelHi ? bm.labelHi : bm.label;
      if (bm.isExtraStop) {
        btn.title = `Fly to ${bm.label}${bm.labelHi ? ` (${bm.labelHi})` : ""} — valley waypoint (not on tour)`;
      }
      btn.addEventListener("click", () => {
        for (const el of bar.querySelectorAll(".bookmark-btn")) el.classList.remove("active");
        btn.classList.add("active");
        this.camCtrl.flyToBookmark(bm, false);
        if (this.labels) {
          this.labels.setActiveTourStop(bm.id === "overview" ? null : bm.id, bm.id === "overview" ? null : bm.label);
        }
        // Sync bottom elevation profile slider if bookmark corresponds to an extra stop, main-river confluence, or milestone
        const conf = this._findConfluenceById(bm.id);
        if (bm.isExtraStop) {
          this.camCtrl.flight.focusedConfluence = null;
          this.camCtrl.flight.focusedExtraStop = bm;
          this._updateFlightReadout();
          this.camCtrl.drawElevationProfile(document.getElementById("profile-canvas"));
        } else if (conf && typeof conf.riverKm === "number") {
          this.camCtrl.syncSliderToConfluence(conf);
        } else {
          this.camCtrl.flight.focusedConfluence = null;
          this.camCtrl.flight.focusedExtraStop = null;
          this.camCtrl.flight.focusedStopStage = bm.stageLabel
            ? { id: bm.id, stage: bm.stageLabel, riverKm: bm.riverKm, elevationM: bm.elevationM }
            : null;
          const samples = this.camCtrl.flight.samples;
          const totalKm = samples.length ? samples[samples.length - 1].km : 0;
          if (typeof bm.riverKm === "number" && totalKm > 0) {
            this.camCtrl.flight.progress = Math.max(0, Math.min(1, bm.riverKm / totalKm));
          } else {
            const ms = (this.camCtrl.milestones || []).find(
              (m) => m.label.toLowerCase() === bm.label.toLowerCase() || (m.shortLabel && m.shortLabel.toLowerCase() === bm.label.toLowerCase())
            );
            if (ms && totalKm > 0) {
              this.camCtrl.flight.progress = Math.max(0, Math.min(1, ms.km / totalKm));
            }
          }
          this._updateFlightReadout();
          this.camCtrl.drawElevationProfile(document.getElementById("profile-canvas"));
        }
      });
      bar.appendChild(btn);
    }
  }

  _populateCredits() {
    const list = document.getElementById("credits-list");
    list.innerHTML = "";
    const introCode = document.querySelector("#credits-modal .modal-intro code");
    if (introCode && this.activeReachId) {
      introCode.textContent = `data/reaches/${this.activeReachId}/`;
    }

    // Terrain elevation adjustment disclosure
    const adjNote = this.reachData.sources.terrainAdjustmentNote || "Riverbeds slightly adjusted so rivers flow downhill.";
    const knownNote = this.reachData.sources.knownDataNote || "";
    const noteCard = document.createElement("div");
    noteCard.className = "credit-item";
    noteCard.innerHTML = `
      <div class="credit-cat">Elevation &amp; Hydrological Note</div>
      <div class="credit-title">${adjNote}</div>
      <div class="credit-meta">All displayed spot elevations, confluence heights, and elevation profiles are read from the original uncarved Copernicus DEM GLO-30 (30 m) dataset.</div>
      ${knownNote ? `<div class="credit-meta" style="margin-top:6px;">${knownNote}</div>` : ""}
    `;
    list.appendChild(noteCard);

    // Show exact river lengths on this map, explicitly marking edge-cut rivers as "shown on this map"
    const showAllInCredits = Boolean(this.reachData.rivers.showTributariesInCredits);
    const mainRivers = (this.reachData.rivers.rivers || []).filter(
      (r) => !r.hidden && (showAllInCredits || r.role !== "tributary")
    );
    if (mainRivers.length) {
      const riverCard = document.createElement("div");
      riverCard.className = "credit-item";
      const rows = mainRivers
        .map(
          (r) =>
            `<span style="display:inline-flex;align-items:center;gap:5px;margin-right:14px;margin-bottom:3px;"><span class="river-dot" style="background:${r.color}"></span><strong>${r.name}:</strong> ${r.lengthLabel || `${r.lengthKm} km`}</span>`
        )
        .join("");
      riverCard.innerHTML = `
        <div class="credit-cat">River Lengths on This Map</div>
        <div class="credit-title">${this.reachData.region.name}</div>
        <div class="credit-meta">${rows}</div>
        <div class="credit-attr">Rivers extending past the regional bounding box are labeled "shown on this map".</div>
      `;
      list.appendChild(riverCard);
    }

    for (const src of this.reachData.sources.sources) {
      const card = document.createElement("div");
      card.className = "credit-item";
      card.innerHTML = `
        <div class="credit-cat">${src.category}</div>
        <div class="credit-title">${src.title}</div>
        <div class="credit-meta">
          <strong>Provider:</strong> ${src.provider}<br/>
          <strong>Coverage / Resolution:</strong> ${src.resolution}<br/>
          <strong>License:</strong> ${src.license} &bull;
          <a href="${src.url}" target="_blank" rel="noopener noreferrer">${src.url}</a>
        </div>
        <div class="credit-attr">${src.attribution}</div>
      `;
      list.appendChild(card);
    }
  }

  _bindUI() {
    // Language switch (EN | हिं | Both — strictly real OSM name:hi tags)
    for (const lbtn of document.querySelectorAll("#lang-switch .lang-btn")) {
      lbtn.addEventListener("click", () => {
        for (const b of document.querySelectorAll("#lang-switch .lang-btn")) b.classList.remove("active");
        lbtn.classList.add("active");
        this.langMode = lbtn.dataset.lang;
        if (this.labels) this.labels.setLanguage(this.langMode);
        if (this.camCtrl) this.camCtrl.langMode = this.langMode;
        this._populateRiverLegend();
        this._populateBookmarks();
        this._updateReachMenuLabels();
        this._updateFlightReadout();
        const endEl = document.getElementById("river-end-callout");
        if (endEl && !endEl.classList.contains("hidden")) {
          this._showRiverEndCallout();
        }
        if (this.labels) this.labels.updateSafeZones();
      });
    }

    // Compass North-up reset button
    document.getElementById("btn-compass")?.addEventListener("click", () => {
      if (this.camCtrl) this.camCtrl.alignNorthUp();
    });

    // Reach Switcher Dropdown
    const reachSelect = document.getElementById("reach-select");
    reachSelect.addEventListener("change", async () => {
      const entry = this.manifest.reaches.find((r) => r.id === reachSelect.value && r.status === "active");
      if (!entry || entry.id === this.activeReachId) return;
      this.loadingOverlay.classList.remove("fade-out");
      this._setProgress(15, `Switching to ${entry.name}...`);
      await this._loadReach(entry);
      this._setProgress(100, "Ready");
      setTimeout(() => this.loadingOverlay.classList.add("fade-out"), 140);
    });

    // Guided River Tour button
    document.getElementById("btn-river-tour").addEventListener("click", () => {
      this.camCtrl.toggleRiverTour();
    });

    // Continuous Fly the River button & dock controls
    document.getElementById("btn-fly-river").addEventListener("click", () => {
      this.camCtrl.toggleRiverFlight();
    });
    document.getElementById("btn-flight-toggle").addEventListener("click", () => {
      if (this.camCtrl.flight.mode === "tour" && this.reachData.region.tour) {
        this.camCtrl.toggleRiverTour();
      } else {
        this.camCtrl.toggleRiverFlight();
      }
    });
    document.getElementById("btn-flight-restart").addEventListener("click", () => {
      if (this.camCtrl.flight.mode === "tour" && this.reachData.region.tour) {
        this.camCtrl.startRiverTour(true);
      } else {
        this.camCtrl.startRiverFlight(true);
      }
    });

    for (const sbtn of document.querySelectorAll(".speed-btn")) {
      sbtn.addEventListener("click", () => {
        for (const b of document.querySelectorAll(".speed-btn")) b.classList.remove("active");
        sbtn.classList.add("active");
        this.camCtrl.setFlightSpeed(parseFloat(sbtn.dataset.speed));
      });
    }

    // Fly the River closing callout actions & global button/map-move auto-hide
    document.getElementById("btn-river-end-again")?.addEventListener("click", () => {
      this._hideRiverEndCallout();
      this.camCtrl?.startRiverFlight(true);
    });
    document.getElementById("btn-river-end-overview")?.addEventListener("click", () => {
      this._hideRiverEndCallout();
      const ov = this.reachData?.region?.cameraBookmarks?.find((b) => b.id === "overview");
      if (ov && this.camCtrl) {
        this.camCtrl.flyToBookmark(ov, false);
        this.camCtrl.flight.focusedConfluence = null;
        this.camCtrl.flight.focusedExtraStop = null;
        for (const el of document.querySelectorAll("#bookmarks-bar .bookmark-btn")) {
          el.classList.toggle("active", el.dataset.bmid === "overview");
        }
      }
    });
    document.addEventListener(
      "click",
      (e) => {
        if (e.target && e.target.closest("button")) {
          this._hideRiverEndCallout();
        }
      },
      true
    );
    window.addEventListener("keydown", (e) => {
      if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "SELECT")) return;
      if (
        ["KeyW", "KeyA", "KeyS", "KeyD", "KeyQ", "KeyE", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Escape"].includes(
          e.code
        )
      ) {
        this._hideRiverEndCallout();
      }
    });

    // Elevation Profile Scrubbing
    const profileCanvas = document.getElementById("profile-canvas");
    let draggingProfile = false;
    const scrubFromPointer = (clientX) => {
      this._hideRiverEndCallout();
      const rect = profileCanvas.getBoundingClientRect();
      const pad = 12;
      const t = (clientX - (rect.left + pad)) / Math.max(1, rect.width - pad * 2);
      this.camCtrl.scrubRiverFlight(t);
      this._updateFlightReadout();
      this.camCtrl.drawElevationProfile(profileCanvas);
    };
    profileCanvas.addEventListener("pointerdown", (e) => {
      draggingProfile = true;
      profileCanvas.setPointerCapture(e.pointerId);
      scrubFromPointer(e.clientX);
    });
    profileCanvas.addEventListener("pointermove", (e) => {
      if (draggingProfile) scrubFromPointer(e.clientX);
    });
    profileCanvas.addEventListener("pointerup", () => {
      draggingProfile = false;
    });

    // Quality Preset Selector
    const qualitySelect = document.getElementById("quality-select");
    qualitySelect.addEventListener("change", async () => {
      this.quality = qualitySelect.value;
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, QUALITY_DPR[this.quality]));
      this._onResize();
      const rebuilt = await this.terrain.setQuality(this.quality);
      if (rebuilt) {
        this.rivers.build();
        this.labels.refreshWorldElevations();
        this.camCtrl.buildRiverFlightPath();
      }
    });

    // Settings Popover
    const settingsPopover = document.getElementById("settings-popover");
    const btnSettings = document.getElementById("btn-settings");
    btnSettings.addEventListener("click", () => {
      const isHidden = settingsPopover.classList.toggle("hidden");
      btnSettings.setAttribute("aria-expanded", String(!isHidden));
    });
    document.getElementById("btn-close-settings").addEventListener("click", () => {
      settingsPopover.classList.add("hidden");
      btnSettings.setAttribute("aria-expanded", "false");
    });

    const exagSelect = document.getElementById("exaggeration-select");
    exagSelect.addEventListener("change", () => {
      const scale = parseFloat(exagSelect.value);
      this.terrain.setVerticalScale(scale);
      this._updateExagBadge(scale);
      this.rivers.build();
      this.labels.refreshWorldElevations();
      this.camCtrl.buildRiverFlightPath();
    });

    const sunAz = document.getElementById("sun-azimuth");
    const sunEl = document.getElementById("sun-elevation");
    const updateSun = () => {
      const az = parseFloat(sunAz.value);
      const el = parseFloat(sunEl.value);
      this.terrain.setSunAngles(az, el);
      const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
      document.getElementById("sun-label").textContent = `${dirs[Math.round(az / 45) % 8]} (${az}\u00B0)`;
      document.getElementById("sun-ele-label").textContent = el >= 65 ? `${el}\u00B0 (High Noon)` : `${el}\u00B0`;
    };
    sunAz.addEventListener("input", updateSun);
    sunEl.addEventListener("input", updateSun);

    document.getElementById("chk-tributaries").addEventListener("change", (e) => {
      this.rivers.setTributariesVisible(e.target.checked);
    });
    document.getElementById("chk-glacier-outline").addEventListener("change", (e) => {
      this.rivers.setGlacierOutlineVisible(e.target.checked);
    });
    document.getElementById("chk-profile-bar").addEventListener("change", (e) => {
      const dock = document.getElementById("flight-dock");
      const filterBar = document.getElementById("filter-bar");
      dock.classList.toggle("hidden", !e.target.checked);
      filterBar.style.bottom = e.target.checked ? "136px" : "26px";
      this.labels.setProfileDockVisible(e.target.checked);
    });

    // Category Filter Chips
    for (const chip of document.querySelectorAll("#category-chips .chip")) {
      chip.addEventListener("click", () => {
        for (const c of document.querySelectorAll("#category-chips .chip")) c.classList.remove("active");
        chip.classList.add("active");
        this.labels.setCategoryFilter(chip.dataset.cat);
      });
    }

    // Search Autocomplete
    const searchInput = document.getElementById("landmark-search");
    const searchResults = document.getElementById("search-results");
    searchInput.addEventListener("input", () => {
      const q = searchInput.value.trim().toLowerCase();
      if (!q) {
        searchResults.classList.add("hidden");
        return;
      }
      const matches = this.labels.items
        .filter(
          (it) =>
            it.data.name.toLowerCase().includes(q) ||
            (it.data.nameHi || "").toLowerCase().includes(q) ||
            (it.data.subtitle || "").toLowerCase().includes(q)
        )
        .sort((a, b) => a.data.tier - b.data.tier || b.data.priority - a.data.priority)
        .slice(0, 12);

      searchResults.innerHTML = "";
      if (!matches.length) {
        const empty = document.createElement("div");
        empty.className = "search-item";
        empty.textContent = "No matching OSM landmarks";
        searchResults.appendChild(empty);
      } else {
        for (const m of matches) {
          const row = document.createElement("div");
          row.className = "search-item";
          row.innerHTML = `
            <span>${m.data.name}</span>
            <span class="search-item-meta">${m.data.category.toUpperCase()} &bull; ${m.data.displayElevationM}m</span>
          `;
          row.addEventListener("click", () => {
            searchResults.classList.add("hidden");
            searchInput.value = m.data.name;
            this._selectLandmark(m);
          });
          searchResults.appendChild(row);
        }
      }
      searchResults.classList.remove("hidden");
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".search-wrap")) {
        searchResults.classList.add("hidden");
      }
    });

    // Inspector Card
    document.getElementById("btn-close-inspector").addEventListener("click", () => {
      document.getElementById("inspector-card").classList.add("hidden");
      this.labels.setSelectedId(null);
    });
    document.getElementById("btn-insp-focus").addEventListener("click", () => {
      if (this._activeEntry) {
        this.camCtrl.flyToWorldPoint(this._activeEntry.worldPos, 5600);
      }
    });

    this.renderer.domElement.addEventListener("dblclick", (e) => this._onTerrainDoubleClick(e));
    this._bindCreditsModal();
  }

  _updateExagBadge(scale) {
    const badge = document.getElementById("exag-badge");
    const div = document.getElementById("exag-divider");
    if (!badge || !div) return;
    const show = Boolean(this.reachData?.region?.showExaggerationBadge) || scale > 1.01;
    if (show && scale > 1.01) {
      const txt = Number.isInteger(scale) ? `${scale}x` : `${scale}x`;
      badge.textContent = `Height exaggerated ${txt}`;
      badge.classList.remove("hidden");
      div.classList.remove("hidden");
    } else {
      badge.classList.add("hidden");
      div.classList.add("hidden");
    }
    this.labels?.updateSafeZones();
  }

  _updateImageryEditionUI() {
    this._updateAttributionBar();
  }

  _updateAttributionBar() {
    const el = document.getElementById("attr-s2-text");
    if (!el) return;
    const editions = this.reachData?.region?.terrain?.imageryEditions;
    const edKey = this.terrain?.imageryEdition || "2016";
    if (editions && editions[edKey]) {
      el.textContent = editions[edKey].attributionShort;
      el.title = editions[edKey].attributionFull;
    } else {
      el.textContent = "Sentinel-2 cloudless (s2maps.eu) by EOX — Copernicus 2016–17 (CC BY 4.0)";
      el.title = "Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2016 & 2017) — CC BY 4.0";
    }
  }

  _bindCreditsModal() {
    const creditsModal = document.getElementById("credits-modal");
    const openCredits = () => creditsModal.classList.remove("hidden");
    const closeCredits = () => creditsModal.classList.add("hidden");
    document.getElementById("btn-credits").addEventListener("click", openCredits);
    document.getElementById("btn-inline-credits").addEventListener("click", openCredits);
    document.getElementById("btn-close-credits").addEventListener("click", closeCredits);
    creditsModal.addEventListener("click", (e) => {
      if (e.target === creditsModal) closeCredits();
    });
  }

  _findConfluenceById(idOrSlug) {
    if (!idOrSlug || !this.reachData?.rivers) return null;
    const raw = String(idOrSlug).toLowerCase();
    const clean = raw.replace(/^conf[-_]/, "");
    const list = this.reachData.rivers.confluences || (this.reachData.rivers.confluence ? [this.reachData.rivers.confluence] : []);
    return (
      list.find(
        (c) =>
          (c.id && (c.id.toLowerCase() === raw || c.id.replace(/^conf[-_]/, "").toLowerCase() === clean)) ||
          (raw.includes("confluence") && c.name && c.name.toLowerCase() === raw)
      ) || null
    );
  }

  _selectLandmark(entry) {
    this._activeEntry = entry;
    const lm = entry.data;
    this.labels.setSelectedId(lm.id);

    const distByTier = { 1: 15000, 2: 12000, 3: 8500, 4: 5800 };
    this.camCtrl.flyToWorldPoint(entry.worldPos, lm.isConfluenceCard ? 10500 : distByTier[lm.tier] || 11000);

    // Clicking a confluence card updates bottom slider, distance, and elevation
    const conf = this._findConfluenceById(lm.id) || (lm.category === "confluence" ? this._findConfluenceById(lm.name) : null);
    if (conf && (typeof conf.riverKm === "number" || typeof conf.parentTotalKm === "number")) {
      this.camCtrl.syncSliderToConfluence(conf);
    } else {
      const tStop = (this.reachData?.region?.tour?.stops || []).find((s) => s.id === lm.id);
      if (tStop) {
        const samples = this.camCtrl.flight.samples;
        const totalKm = samples.length ? samples[samples.length - 1].km : 0;
        if (totalKm > 0) this.camCtrl.flight.progress = Math.max(0, Math.min(1, tStop.riverKm / totalKm));
        this.camCtrl.flight.focusedConfluence = null;
        this.camCtrl.flight.focusedExtraStop = null;
        this.camCtrl.flight.focusedStopStage = { id: tStop.id, stage: tStop.name, riverKm: tStop.riverKm, elevationM: tStop.elevationM };
      }
      this._updateFlightReadout();
      this.camCtrl.drawElevationProfile(document.getElementById("profile-canvas"));
    }

    const card = document.getElementById("inspector-card");
    document.getElementById("insp-badge").textContent = lm.isConfluenceCard
      ? "CONFLUENCE"
      : `${lm.category} \u2022 ${lm.subtype}`;
    document.getElementById("insp-title").textContent = lm.name;
    document.getElementById("insp-subtitle").textContent =
      lm.subtitle ||
      (lm.category === "peak"
        ? `Mountain Summit (${lm.eleSource || "Surveyed"})`
        : this.reachData.region.name);
    const tidalKm = this.reachData?.region?.tidalFromKm;
    const isLmTidal = Boolean(lm.isTidal || (typeof tidalKm === "number" && typeof lm.riverKm === "number" && lm.riverKm >= tidalKm));
    document.getElementById("insp-ele").textContent = this._formatElevation(lm.displayElevationM, lm.riverKm, isLmTidal);
    document.getElementById("insp-coords").textContent = `${lm.lat.toFixed(4)}\u00B0N, ${lm.lon.toFixed(4)}\u00B0E`;
    const tierNames = {
      1: "Tier 1 (Macro)",
      2: "Tier 2 (Regional)",
      3: "Tier 3 (Valley)",
      4: "Tier 4 (Local)",
    };
    document.getElementById("insp-tier").textContent = tierNames[lm.tier] || `Tier ${lm.tier}`;
    document.getElementById("insp-osm").textContent = lm.osmId || "Copernicus 30m";
    card.classList.remove("hidden");
  }

  _onTerrainDoubleClick(e) {
    if (!this.terrain?.terrainMesh) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointerNdc, this.camera);
    const hits = this.raycaster.intersectObject(this.terrain.terrainMesh, false);
    if (!hits.length) return;

    const pt = hits[0].point;
    const { lon, lat } = this.reachData.projector.xzToLonLat(pt.x, pt.z);
    // Always display original uncarved Copernicus 30m DEM elevation
    const trueEleM = Math.round(this.terrain.sampleOriginalElevation(pt.x, pt.z));

    this._activeEntry = { worldPos: pt.clone() };
    this.labels.setSelectedId(null);
    this.camCtrl.flyToWorldPoint(pt, 10500);

    const card = document.getElementById("inspector-card");
    document.getElementById("insp-badge").textContent = "TERRAIN POINT";
    document.getElementById("insp-title").textContent = "Copernicus DEM Sample";
    document.getElementById("insp-subtitle").textContent = "True 30 m Digital Elevation Surface";
    document.getElementById("insp-ele").textContent = `${trueEleM.toLocaleString()} m`;
    document.getElementById("insp-coords").textContent = `${lat.toFixed(4)}\u00B0N, ${lon.toFixed(4)}\u00B0E`;
    document.getElementById("insp-tier").textContent = "Direct Surface Query";
    document.getElementById("insp-osm").textContent = "GLO-30 COG";
    card.classList.remove("hidden");
  }

  _syncFlightButtons(flight) {
    const heroBtn = document.getElementById("btn-fly-river");
    const heroLabel = document.getElementById("fly-btn-label");
    const heroIcon = heroBtn.querySelector(".fly-icon");

    const tourBtn = document.getElementById("btn-river-tour");
    const tourLabel = document.getElementById("tour-btn-label");
    const tourIcon = tourBtn.querySelector(".tour-icon");

    const dockToggle = document.getElementById("btn-flight-toggle");

    const isRiverPlaying = flight.playing && flight.mode === "river";
    const isTourPlaying = flight.playing && flight.mode === "tour";

    heroBtn.classList.toggle("active", isRiverPlaying);
    heroIcon.textContent = isRiverPlaying ? "\u23F8" : "\u25B6";
    heroLabel.textContent = isRiverPlaying ? "Pause Flight" : "Fly the River";

    const idleTourLabel = this.reachData?.region?.tour?.buttonLabel || "Indus Tour";
    tourBtn.classList.toggle("active", isTourPlaying);
    tourIcon.textContent = isTourPlaying ? "\u23F8" : "\u2726";
    tourLabel.textContent = isTourPlaying ? "Pause Tour" : idleTourLabel;

    dockToggle.textContent = flight.playing ? "\u23F8" : "\u25B6";

    // Tour Stop Callout announcement: wait until camera stops AND stop is projected on screen
    const waitOnScreen = Boolean(this.reachData?.region?.tour?.waitForStopCalloutOnScreen);
    const hasStopCallout = flight.mode === "tour" && Boolean(flight.pausingAtStop?.callout);
    if (hasStopCallout) {
      if (!waitOnScreen) {
        this._showStopCallout(5000, flight.pausingAtStop.callout);
      }
    } else {
      this._stopCalloutShownForStop = false;
      if (!flight.pausingAtStop && flight.progress < 0.05) {
        this._hideStopCallout();
      }
    }

    // Show closing callout ONLY when "Fly the River" (mode === "river") reaches the end (not at end of Tour)
    if (flight.riverFlightCompleted && flight.mode === "river" && !flight.playing) {
      flight.riverFlightCompleted = false;
      this._showRiverEndCallout();
    } else if (flight.playing) {
      this._hideRiverEndCallout();
    }

    this._updateFlightReadout();
    this.camCtrl.drawElevationProfile(document.getElementById("profile-canvas"));
  }

  _formatElevation(eleM, km = null, forceTidal = false) {
    const tidalKm = this.reachData?.region?.tidalFromKm;
    const isTidal = Boolean(forceTidal || (typeof tidalKm === "number" && typeof km === "number" && km >= tidalKm));
    if (isTidal) {
      if (this.langMode === "hi") return "समुद्र तल के पास";
      if (this.langMode === "both") {
        return "near sea level / समुद्र तल के पास";
      }
      return "near sea level";
    }
    return `${Math.round(eleM).toLocaleString()} m`;
  }

  _showRiverEndCallout() {
    const el = document.getElementById("river-end-callout");
    const txt = document.getElementById("river-end-text");
    const btnAgain = document.getElementById("btn-river-end-again");
    const btnOv = document.getElementById("btn-river-end-overview");
    if (!el || !txt || !btnAgain || !btnOv) return;

    const custom = this.reachData?.region?.closingCallout;
    const hiMsg = custom?.hi || "नक्शा यहाँ समाप्त होता है, सिंधु आगे नंगा पर्वत की ओर बहती है";
    const enMsg = custom?.en || "The map ends here. The Indus flows on towards Nanga Parbat.";
    if (this.langMode === "hi") {
      txt.textContent = hiMsg;
      btnAgain.textContent = "फिर से देखें";
      btnOv.textContent = "पूरा नक्शा";
    } else if (this.langMode === "both") {
      txt.textContent = `${hiMsg} / ${enMsg}`;
      btnAgain.textContent = "Watch again / फिर से देखें";
      btnOv.textContent = "Overview / पूरा नक्शा";
    } else {
      txt.textContent = enMsg;
      btnAgain.textContent = "Watch again";
      btnOv.textContent = "Overview";
    }
    el.classList.remove("hidden");
    const endPinId = this.reachData?.region?.wideEndView?.pinStopId;
    const endPinName = this.reachData?.region?.wideEndView?.pinStopName;
    if (this.labels && endPinId) {
      this.labels.setActiveTourStop(endPinId, endPinName || endPinId);
    }
  }

  _hideRiverEndCallout() {
    const el = document.getElementById("river-end-callout");
    const wasOpen = Boolean(el && !el.classList.contains("hidden"));
    if (el) el.classList.add("hidden");
    if (wasOpen && this.labels && !this.camCtrl?.flight?.pausingAtStop && !this.camCtrl?.flight?.focusedExtraStop) {
      this.labels.setActiveTourStop(null, null);
    }
  }

  _showStopCallout(durationMs = 5000, customCallout = null) {
    const el = document.getElementById("stop-callout");
    if (!el || !customCallout) return;
    const hi = customCallout.hi || "";
    const en = customCallout.en || "";
    if (this.langMode === "hi" && hi) el.textContent = hi;
    else if (this.langMode === "en" && en) el.textContent = en;
    else el.textContent = hi && en ? `${hi} / ${en}` : hi || en;
    if (this._stopCalloutTimer) {
      clearTimeout(this._stopCalloutTimer);
    }
    el.classList.remove("hidden");
    this._stopCalloutTimer = setTimeout(() => {
      el.classList.add("hidden");
      this._stopCalloutTimer = null;
    }, durationMs);
  }

  _hideStopCallout() {
    if (this._stopCalloutTimer) {
      clearTimeout(this._stopCalloutTimer);
      this._stopCalloutTimer = null;
    }
    const el = document.getElementById("stop-callout");
    if (el) el.classList.add("hidden");
  }

  _updateFlightReadout() {
    if (!this.camCtrl) return;
    const tele = this.camCtrl.getFlightTelemetry();
    const isClipped = tele.isClipped !== undefined ? tele.isClipped : this.reachData.rivers.flyPathClipped;
    const clipHtml = isClipped
      ? `<span class="km-map-note"> (shown on this map)</span>`
      : "";
    document.getElementById("flight-river-name").textContent = tele.riverName;
    document.getElementById("flight-km").innerHTML = `${tele.km.toFixed(1)} / ${tele.totalKm.toFixed(1)} km${clipHtml}`;
    const eleEl = document.getElementById("flight-ele");
    const tidalKm = this.reachData?.region?.tidalFromKm;
    const isTidal = Boolean(tele.isTidal || (typeof tidalKm === "number" && tele.km >= tidalKm));
    eleEl.textContent = this._formatElevation(tele.eleM, tele.km, isTidal);
    eleEl.classList.toggle("ele-tidal", isTidal);
    document.getElementById("flight-stage").textContent = tele.stage;
    if (this.labels) {
      if (tele.activeStopId || tele.activeStopName) {
        this.labels.setActiveTourStop(tele.activeStopId, tele.activeStopName);
      } else if (this.camCtrl.flight.playing) {
        this.labels.setActiveTourStop(null, null);
      }
    }
  }

  _onResize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    if (this.labels) {
      this.labels.updateSafeZones();
    }
    if (this.camCtrl) {
      this.camCtrl.drawElevationProfile(document.getElementById("profile-canvas"));
    }
  }

  _animate() {
    if (!this.camCtrl || !this.terrain || !this.rivers || !this.labels) return;

    const dt = Math.min(this.clock.getDelta(), 0.1);
    const elapsed = this.clock.elapsedTime;

    this.camCtrl.update(dt);
    if (this.skyMesh && this.camera.far > 600000) {
      this.skyMesh.position.copy(this.camera.position);
    }
    this.rivers.update(elapsed, this.camera);

    // Trigger stop callout ONLY after camera stops AND the stop is projected on screen
    const fl = this.camCtrl.flight;
    const waitStopOnScreen = Boolean(this.reachData?.region?.tour?.waitForStopCalloutOnScreen);
    const activeCalloutStop =
      fl.mode === "tour" && fl.playing && fl.pausingAtStop && fl.pausingAtStop.callout
        ? fl.pausingAtStop
        : null;
    if (waitStopOnScreen && activeCalloutStop && !this._stopCalloutShownForStop) {
      const pauseElapsed = (fl.currentPauseTotalSec || fl.pauseTotalSec) - fl.pauseRemainingSec;
      if (pauseElapsed >= 1.05 && activeCalloutStop.worldTarget) {
        const ndc = activeCalloutStop.worldTarget.clone().project(this.camera);
        if (Math.abs(ndc.x) < 0.85 && Math.abs(ndc.y) < 0.85 && ndc.z > -1.0 && ndc.z < 1.0) {
          this._stopCalloutShownForStop = true;
          this._showStopCallout(5000, activeCalloutStop.callout);
        }
      }
    }

    const orbitDistM = this.camera.position.distanceTo(this.camCtrl.controls.target);
    this.terrain.updateZoomImagery(this.camCtrl.controls.target, orbitDistM);
    const labelStats = this.labels.update(
      this.camera,
      orbitDistM,
      window.innerWidth,
      window.innerHeight
    );

    this.renderer.render(this.scene, this.camera);

    this.fpsFrames++;
    this.fpsAccum += dt;
    if (this.fpsAccum >= 0.5) {
      this.currentFps = Math.round(this.fpsFrames / this.fpsAccum);
      const fpsEl = document.getElementById("fps-counter");
      fpsEl.textContent = String(this.currentFps);
      fpsEl.style.color =
        this.currentFps >= 48 ? "#34d399" : this.currentFps >= 30 ? "#fbbf24" : "#f87171";
      this.fpsFrames = 0;
      this.fpsAccum = 0;
    }

    this.uiFrameCounter++;
    if (this.uiFrameCounter % 4 === 0) {
      if (this.camCtrl.flight.playing) {
        this._updateFlightReadout();
        this.camCtrl.drawElevationProfile(document.getElementById("profile-canvas"));
      }

      const lodDesc = {
        1: "T1",
        2: "T2",
        3: "T3",
        4: "T4",
      };
      document.getElementById("lod-indicator").textContent = `${
        lodDesc[labelStats.effectiveGlobalTier]
      } \u00B7 ${labelStats.shownCount}`;

      const tgt = this.camCtrl.controls.target;
      const { lon, lat } = this.reachData.projector.xzToLonLat(tgt.x, tgt.z);
      document.getElementById("cam-coords-readout").textContent = `${lat.toFixed(3)}\u00B0N, ${lon.toFixed(
        3
      )}\u00B0E \u2022 Cam ${(orbitDistM / 1000).toFixed(1)} km`;

      this._updateCompassAndScale(orbitDistM);

      const gpuLine = document.getElementById("gpu-stats-line");
      if (gpuLine) {
        if (!this._gpuName) {
          const gl = this.renderer.getContext();
          const dbg = gl.getExtension("WEBGL_debug_renderer_info");
          this._gpuName = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        }
        const info = this.renderer.info.render;
        gpuLine.textContent = `GPU: ${this._gpuName} \u2022 ${info.calls} draw calls \u2022 ${(
          info.triangles / 1000
        ).toFixed(0)}k tris`;
      }
    }
  }

  _updateCompassAndScale(orbitDistM) {
    // 1. Compass rotation: world -Z is Geographic North, +X is East
    const lookDir = new THREE.Vector3();
    this.camera.getWorldDirection(lookDir);
    const headingRad = Math.atan2(lookDir.x, -lookDir.z); // 0 = looking North, +PI/2 = looking East
    const headingDeg = ((THREE.MathUtils.radToDeg(headingRad) % 360) + 360) % 360;

    const needle = document.getElementById("compass-needle");
    if (needle) {
      // Needle points toward geographic North relative to screen up
      needle.setAttribute("transform", `rotate(${(-headingDeg).toFixed(1)} 20 20)`);
    }
    const degEl = document.getElementById("compass-deg");
    if (degEl) {
      const dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
      const card = dirs[Math.round(headingDeg / 45) % 8];
      degEl.textContent = `${Math.round(headingDeg)}\u00B0 ${card}`;
    }

    // 2. Dynamic Metric Scale Bar at camera focus distance
    const fovRad = THREE.MathUtils.degToRad(this.camera.fov);
    const visibleHeightM = 2.0 * orbitDistM * Math.tan(fovRad * 0.5);
    const metersPerPx = visibleHeightM / Math.max(1, window.innerHeight);
    const targetMeters = metersPerPx * 96.0;

    const niceSteps = [100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
    let chosenM = niceSteps[0];
    for (const s of niceSteps) {
      if (s <= targetMeters * 1.35) chosenM = s;
    }
    const barPx = THREE.MathUtils.clamp(Math.round(chosenM / metersPerPx), 44, 140);
    const barEl = document.getElementById("scale-bar");
    const lblEl = document.getElementById("scale-label");
    if (barEl) barEl.style.width = `${barPx}px`;
    if (lblEl) {
      lblEl.textContent = chosenM >= 1000 ? `${chosenM / 1000} km` : `${chosenM} m`;
    }
  }
}

const app = new IndusExplorerApp();
window.__indusExplorer = app;
app.init();
