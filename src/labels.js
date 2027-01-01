/**
 * Zoom-Tiered, Strictly Zero-Overlap 3D Spatial Label & Confluence Info-Card Engine.
 *
 * Supports:
 *  - Rich 3D-anchored Confluence Info Cards (name, meeting rivers with colored dots, km or elevation in m).
 *  - Standard 4-tier zoom-adaptive labels (cities, towns, villages, peaks, glaciers, valleys, dams, sacred sites).
 *  - Strict 2D AABB screen-space collision solver guaranteeing 0 overlapping labels/cards at all zoom levels.
 */

import * as THREE from "../vendor/three/three.module.min.js";

const CATEGORY_ICONS = {
  confluence: "\u2726",
  place: "\u25CF",
  peak: "\u25B2",
  glacier: "\u2756",
  valley: "\u223F",
  dam: "\u26E8",
  ghat: "\u25CF",
  temple: "\u25CF",
};

const TIER_MAX_DIST_M = {
  1: 310000,
  2: 82000,
  3: 35000,
  4: 15500,
};

export class LabelSystem {
  constructor(containerEl, terrain, reachData, onSelectLandmark) {
    this.container = containerEl;
    this.terrain = terrain;
    this.reachData = reachData;
    this.projector = reachData.projector;
    this.landmarks = reachData.landmarks;
    this.distScale = reachData.region?.labelDistScale || 1.0;
    this.onSelectLandmark = onSelectLandmark;

    this.activeCategory = "all";
    this.langMode = "en"; // "en" | "hi" | "both"
    this.selectedId = null;
    this.activeTourStopId = null;
    this.profileDockVisible = true;

    this.items = [];
    this.acceptedBoxes = [];
    this._projVec = new THREE.Vector3();
    this._frustum = new THREE.Frustum();
    this._projScreenMatrix = new THREE.Matrix4();

    this.topHudEl = document.getElementById("top-hud");
    this.filterBarEl = document.getElementById("filter-bar");
    this.flightDockEl = document.getElementById("flight-dock");
    this.leaderSvg = document.getElementById("leader-lines-layer");
    this._cachedSafeTop = 68;
    this._cachedSafeBottomPad = 174;

    this._initDomElements();
  }

  updateSafeZones() {
    const mapWidgetsEl = document.getElementById("map-widgets");
    const hudCenterEl = document.querySelector("#top-hud .hud-center");
    if (mapWidgetsEl) {
      if (window.innerWidth > 720 && hudCenterEl) {
        mapWidgetsEl.style.top = "";
        const cRect = hudCenterEl.getBoundingClientRect();
        const wRect = mapWidgetsEl.getBoundingClientRect();
        if (cRect.right > wRect.left - 10 && cRect.bottom > wRect.top - 4 && cRect.top < wRect.bottom + 4) {
          mapWidgetsEl.style.top = `${Math.ceil(cRect.bottom) + 8}px`;
        }
      } else {
        mapWidgetsEl.style.top = "";
      }
    }
    const hudRect = this.topHudEl ? this.topHudEl.getBoundingClientRect() : null;
    this._mapWidgetExclusionBox = null;
    if (hudRect) {
      let topLimit = Math.ceil(hudRect.bottom) + 10;
      let calloutTopPx = Math.ceil(hudRect.bottom) + 10;
      if (window.innerWidth > 720 && mapWidgetsEl && mapWidgetsEl.style.top) {
        const mwRect = mapWidgetsEl.getBoundingClientRect();
        const mwBot = Math.ceil(mwRect.bottom) + 8;
        calloutTopPx = Math.max(calloutTopPx, mwBot);
        // Reserve only #map-widgets' own right-hand rectangle (instead of blocking the full top width,
        // so northern landmarks stay visible on the left/center of overview!)
        this._mapWidgetExclusionBox = {
          x1: mwRect.left - 8,
          y1: mwRect.top - 6,
          x2: mwRect.right + 8,
          y2: mwRect.bottom + 8,
        };
      }
      this._cachedSafeTop = Math.max(56, topLimit);
      const calloutTop = `${calloutTopPx}px`;
      const stopEl = document.getElementById("stop-callout");
      const endEl = document.getElementById("river-end-callout");
      if (stopEl) stopEl.style.top = calloutTop;
      if (endEl) endEl.style.top = calloutTop;
    }
    const dockH = this.flightDockEl && !this.flightDockEl.classList.contains("hidden") ? this.flightDockEl.offsetHeight : 0;
    const filterH = this.filterBarEl ? this.filterBarEl.offsetHeight : 0;
    let bottomReserve = dockH > 0 ? dockH + filterH + 38 : filterH + 38;
    if (window.innerWidth <= 720 && mapWidgetsEl) {
      const mwRect = mapWidgetsEl.getBoundingClientRect();
      if (mwRect.height > 0) {
        // Reserve only #map-widgets' own right-side rectangle instead of blocking the entire bottom width!
        this._mapWidgetExclusionBox = {
          x1: mwRect.left - 8,
          y1: mwRect.top - 8,
          x2: mwRect.right + 8,
          y2: mwRect.bottom + 8,
        };
      }
    }
    this._cachedSafeBottomPad = Math.max(58, bottomReserve);
  }

  _initDomElements() {
    this.container.innerHTML = "";
    const frag = document.createDocumentFragment();

    for (const lm of this.landmarks) {
      if (lm.hidden) continue;
      const { x, z } = this.projector.lonLatToXZ(lm.lon, lm.lat);
      const baseEle = lm.elevationM;

      let pill;
      if (lm.isConfluenceCard) {
        pill = this._createConfluenceCardElement(lm);
      } else {
        pill = this._createStandardPillElement(lm);
      }

      const dot = document.createElement("div");
      dot.className = `map-pin-dot cat-${lm.category}`;
      if (lm.joiningColor) {
        dot.style.background = lm.joiningColor;
        dot.style.boxShadow = `0 0 10px ${lm.joiningColor}`;
      }
      dot.style.transform = "translate3d(-9999px, -9999px, 0)";
      dot.style.opacity = "0";
      dot.style.visibility = "hidden";

      let leaderCasing = null;
      let leaderLine = null;
      if (lm.isConfluenceCard && this.leaderSvg) {
        const ns = "http://www.w3.org/2000/svg";
        leaderCasing = document.createElementNS(ns, "line");
        leaderCasing.setAttribute("stroke", "rgba(5, 10, 20, 0.85)");
        leaderCasing.setAttribute("stroke-width", "3.4");
        leaderCasing.setAttribute("stroke-linecap", "round");
        leaderCasing.style.display = "none";

        leaderLine = document.createElementNS(ns, "line");
        leaderLine.setAttribute("stroke", lm.joiningColor || "#fbbf24");
        leaderLine.setAttribute("stroke-width", "1.6");
        leaderLine.setAttribute("stroke-linecap", "round");
        leaderLine.setAttribute("stroke-dasharray", "3 2");
        leaderLine.style.display = "none";

        this.leaderSvg.appendChild(leaderCasing);
        this.leaderSvg.appendChild(leaderLine);
      }

      const entry = {
        data: lm,
        isCard: Boolean(lm.isConfluenceCard),
        baseX: x,
        baseZ: z,
        baseEle,
        worldPos: new THREE.Vector3(x, baseEle, z),
        pill,
        dot,
        leaderCasing,
        leaderLine,
        w: lm.isConfluenceCard ? 172 : 110,
        h: lm.isConfluenceCard ? 44 : 24,
        wasVisible: false,
        screenBox: null,
      };

      pill.addEventListener("click", (e) => {
        e.stopPropagation();
        this.selectedId = lm.id;
        if (this.onSelectLandmark) this.onSelectLandmark(entry);
      });

      frag.appendChild(dot);
      frag.appendChild(pill);
      this.items.push(entry);
    }

    this.container.appendChild(frag);
    this.updateSafeZones();
    requestAnimationFrame(() => this.remeasureAll());
  }

  _formatName(enName, hiName) {
    if (this.langMode === "hi") {
      return hiName || enName;
    }
    if (this.langMode === "both") {
      return hiName && hiName !== enName ? `${enName} \u00B7 ${hiName}` : enName;
    }
    return enName;
  }

  setLanguage(mode) {
    if (!["en", "hi", "both"].includes(mode)) return;
    this.langMode = mode;
    for (const item of this.items) {
      if (item.isCard) {
        this._renderConfluenceCardContent(item.pill, item.data);
      } else {
        this._renderStandardPillContent(item.pill, item.data);
      }
    }
    // Re-measure cached pixel dimensions immediately so 2D AABB collision stays 100% overlap-free
    this.remeasureAll();
  }

  _createConfluenceCardElement(lm) {
    const card = document.createElement("div");
    card.className = "confluence-card map-label tier-1 cat-confluence";
    if (lm.joiningColor) {
      card.style.borderColor = lm.joiningColor;
    }
    card.style.borderRadius = "10px";
    card.style.display = "block";
    card.style.padding = "6px 10px";
    card.style.transform = "translate3d(-9999px, -9999px, 0)";
    card.style.opacity = "0";
    card.style.visibility = "hidden";
    this._renderConfluenceCardContent(card, lm);
    return card;
  }

  _renderConfluenceCardContent(card, lm) {
    const titleTxt = this._formatName(lm.name, lm.nameHi);
    const primTxt = this._formatName(lm.primaryRiver || "Indus", lm.primaryRiverHi);
    const joinTxt = this._formatName(lm.joiningRiver || "", lm.joiningRiverHi);
    const outName = lm.outRiver ? this._formatName(lm.outRiver, lm.outRiverHi) : "";
    const outSuffix = outName ? ` &rarr; ${outName}` : "";

    const rightStat =
      lm.showKmInCard && typeof lm.riverKm === "number"
        ? `km ${Math.round(lm.riverKm)}`
        : `${lm.displayElevationM.toLocaleString()} m`;

    card.innerHTML = `
      <div class="confluence-card-head">
        <span class="confluence-card-title"><span style="color:${lm.joiningColor || "#fbbf24"}">\u2726</span> ${titleTxt}</span>
        <span class="confluence-card-ele">${rightStat}</span>
      </div>
      <div class="confluence-card-rivers">
        <span class="river-dot" style="background:${lm.primaryColor || "#e2e8f0"}"></span>
        <span>${primTxt}</span>
        <span style="opacity:0.65">+</span>
        <span class="river-dot" style="background:${lm.joiningColor || "#fbbf24"}"></span>
        <span>${joinTxt}${outSuffix}</span>
      </div>
    `;
  }

  _createStandardPillElement(lm) {
    const pill = document.createElement("div");
    pill.className = lm.isRiverBanner
      ? `map-label tier-1 cat-confluence indus-river-banner`
      : `map-label tier-${lm.tier} cat-${lm.category}`;
    pill.style.transform = "translate3d(-9999px, -9999px, 0)";
    pill.style.opacity = "0";
    pill.style.visibility = "hidden";
    this._renderStandardPillContent(pill, lm);
    return pill;
  }

  _renderStandardPillContent(pill, lm) {
    pill.innerHTML = "";
    const iconSpan = document.createElement("span");
    iconSpan.className = "lbl-icon";
    iconSpan.textContent = lm.isRiverBanner ? "\u2248" : CATEGORY_ICONS[lm.category] || "\u25CF";
    pill.appendChild(iconSpan);

    const nameSpan = document.createElement("span");
    nameSpan.textContent =
      lm.isRiverBanner && !lm.followLangSwitch ? lm.name : this._formatName(lm.name, lm.nameHi);
    pill.appendChild(nameSpan);

    if (lm.category === "peak" || lm.subtype === "river_source") {
      const eleSpan = document.createElement("span");
      eleSpan.className = "lbl-ele";
      eleSpan.textContent = `${lm.displayElevationM.toLocaleString()} m`;
      pill.appendChild(eleSpan);
    }
  }

  remeasureAll() {
    for (const item of this.items) {
      const w = item.pill.offsetWidth;
      const h = item.pill.offsetHeight;
      if (w > 0 && h > 0) {
        item.w = w;
        item.h = h;
      }
    }
  }

  refreshWorldElevations() {
    for (const item of this.items) {
      const y = this.terrain.sampleMeshHeight(item.baseX, item.baseZ, true) + (item.isCard ? 45.0 : 28.0);
      item.worldPos.set(item.baseX, y, item.baseZ);
    }
  }

  setCategoryFilter(cat) {
    this.activeCategory = cat;
  }

  setSelectedId(id) {
    this.selectedId = id;
  }

  setActiveTourStop(stopSlug, stopName = null) {
    let targetId = null;
    if (stopSlug || stopName) {
      const confId = stopSlug ? `conf-${stopSlug}` : null;
      const slugLow = stopSlug ? String(stopSlug).toLowerCase() : "";
      const slugWords = slugLow.replace(/_/g, " ").trim();
      const nameLow = stopName ? String(stopName).toLowerCase() : "";
      let best = null;
      for (const item of this.items) {
        const lm = item.data;
        if (confId && lm.id === confId) {
          best = item;
          break;
        }
        if (slugLow && lm.id && lm.id.toLowerCase() === slugLow) {
          best = item;
          break;
        }
        const lmNameLow = (lm.name || "").toLowerCase();
        if (
          (nameLow && lmNameLow === nameLow) ||
          (slugLow && lmNameLow === slugLow) ||
          (slugWords && lmNameLow === slugWords)
        ) {
          if (!best || lm.tier < best.data.tier || (lm.tier === best.data.tier && lm.priority > best.data.priority)) {
            best = item;
          }
        }
      }
      targetId = best ? best.data.id : confId;
    }
    if (this.activeTourStopId === targetId) return;
    this.activeTourStopId = targetId;
    for (const item of this.items) {
      if (item.isCard) {
        item.pill.classList.toggle("active-stop", item.data.id === targetId);
      }
    }
  }

  setProfileDockVisible(visible) {
    this.profileDockVisible = visible;
  }

  _matchesCategory(lm) {
    if (this.activeCategory === "all") return true;
    if (this.activeCategory === "glacier_valley") {
      return lm.category === "glacier" || lm.category === "valley";
    }
    if (this.activeCategory === "sacred") {
      return lm.category === "ghat" || lm.category === "temple";
    }
    return lm.category === this.activeCategory;
  }

  update(camera, orbitDistM, viewportW, viewportH) {
    this._projScreenMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._projScreenMatrix);

    const ds = this.distScale || 1.0;
    let globalMaxTier = 1;
    if (orbitDistM < 18500 * ds) globalMaxTier = 4;
    else if (orbitDistM < 44000 * ds) globalMaxTier = 3;
    else if (orbitDistM < 96000 * ds) globalMaxTier = 2;

    const filterTierBonus = this.activeCategory === "all" ? 0 : 1;
    const effectiveGlobalTier = Math.min(4, globalMaxTier + filterTierBonus);
    const distMultiplier = (this.activeCategory === "all" ? 1.0 : 1.85) * ds;

    let safeTop = this._cachedSafeTop;
    for (const cid of ["stop-callout", "river-end-callout"]) {
      const cel = document.getElementById(cid);
      if (cel && !cel.classList.contains("hidden")) {
        const cr = cel.getBoundingClientRect();
        if (cr.height > 0) safeTop = Math.max(safeTop, Math.ceil(cr.bottom) + 6);
      }
    }
    const safeBottom = viewportH - this._cachedSafeBottomPad;
    const safeLeft = 10;
    const safeRight = viewportW - 10;
    const horizonCullM = this.reachData.region?.horizonCullDistM || 0;

    const candidates = [];

    for (const item of this.items) {
      const lm = item.data;
      const isPinned = lm.id === this.selectedId || lm.id === this.activeTourStopId;

      if (!isPinned && !this._matchesCategory(lm)) {
        this._hideItem(item);
        continue;
      }

      if (!isPinned && lm.tier > effectiveGlobalTier) {
        this._hideItem(item);
        continue;
      }

      const dist = camera.position.distanceTo(item.worldPos);
      if (!isPinned && horizonCullM > 0 && orbitDistM < 85000 && dist > horizonCullM) {
        this._hideItem(item);
        continue;
      }
      const maxAllowedDist = (TIER_MAX_DIST_M[lm.tier] || 20000) * distMultiplier;
      if (!isPinned && dist > maxAllowedDist) {
        this._hideItem(item);
        continue;
      }

      if (!this._frustum.containsPoint(item.worldPos)) {
        this._hideItem(item);
        continue;
      }

      this._projVec.copy(item.worldPos).project(camera);
      if (this._projVec.z > 1.0 || this._projVec.z < -1.0) {
        this._hideItem(item);
        continue;
      }

      const sx = (this._projVec.x * 0.5 + 0.5) * viewportW;
      const sy = (-this._projVec.y * 0.5 + 0.5) * viewportH;

      if (sx < safeLeft || sx > safeRight || sy < safeTop || sy > safeBottom) {
        this._hideItem(item);
        continue;
      }

      const skipOcclusion =
        isPinned ||
        item.isCard ||
        lm.category === "peak" ||
        (lm.tier === 1 && orbitDistM > 50000);
      if (!skipOcclusion && dist > 2200) {
        if (this.terrain.isOccludedByTerrain(item.worldPos, camera.position)) {
          this._hideItem(item);
          continue;
        }
      }

      const hysteresisBonus = item.wasVisible ? 2.5 : 0.0;
      candidates.push({
        item,
        isPinned,
        tier: lm.tier,
        score: lm.priority + hysteresisBonus,
        dist,
        sx,
        sy,
      });
    }

    candidates.sort((a, b) => {
      if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
      const aPF = Boolean(a.item.data.pinFirst);
      const bPF = Boolean(b.item.data.pinFirst);
      if (aPF !== bPF) return aPF ? -1 : 1;
      if (a.item.isCard !== b.item.isCard) return a.item.isCard ? -1 : 1;
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (Math.abs(b.score - a.score) > 0.5) return b.score - a.score;
      return a.dist - b.dist;
    });

    const placedBoxes = [];
    if (this._mapWidgetExclusionBox) {
      placedBoxes.push(this._mapWidgetExclusionBox);
    }
    this.acceptedBoxes = [];
    const PAD = 7;
    const MAX_VISIBLE = 30;
    let shownCount = 0;

    // Pre-reserve a clear visual window around each visible confluence pin
    // so neither confluence cards nor nearby village/landmark labels ever cover the river junction!
    // (Skip pre-reserving over a higher-priority pinFirst landmark.)
    const pinFirstAnchors = candidates.filter((c) => c.item.data.pinFirst && !c.item.isCard);
    for (const cand of candidates) {
      if (cand.item.isCard) {
        const blocksPinFirst = pinFirstAnchors.some(
          (pf) => Math.hypot(pf.sx - cand.sx, pf.sy - cand.sy) < 34
        );
        if (blocksPinFirst) continue;
        const clearR = orbitDistM < 30000 ? 28 : 16;
        placedBoxes.push({
          x1: cand.sx - clearR,
          y1: cand.sy - clearR,
          x2: cand.sx + clearR,
          y2: cand.sy + clearR,
        });
      }
    }

    for (const cand of candidates) {
      const { item, sx, sy, isPinned } = cand;
      const isPinFirst = Boolean(item.data.pinFirst);
      if (shownCount >= MAX_VISIBLE && !isPinned && !isPinFirst) {
        this._hideItem(item);
        continue;
      }

      const dotBox = { x1: sx - 5, y1: sy - 5, x2: sx + 5, y2: sy + 5 };
      if (!isPinned && !isPinFirst && !item.isCard && this._intersectsAny(dotBox, placedBoxes)) {
        this._hideItem(item);
        continue;
      }

      const w = item.w;
      const h = item.h;

      // Offset confluence cards aside with generous leader-line distance (scaled down cleanly on narrow phone screens)
      const isNarrow = viewportW < 640;
      const dxOff = isNarrow ? (orbitDistM < 30000 ? 22 : 14) : (orbitDistM < 30000 ? 56 : 26);
      const dyOff = isNarrow ? (orbitDistM < 30000 ? 26 : 16) : (orbitDistM < 30000 ? 42 : 20);
      const clampX = (x) => Math.max(safeLeft, Math.min(x, safeRight - w));
      const clampY = (y) => Math.max(safeTop, Math.min(y, safeBottom - h));
      const placements = item.isCard
        ? [
            { lx: sx + dxOff, ly: sy - h - dyOff },
            { lx: sx - w - dxOff, ly: sy - h - dyOff },
            { lx: sx + dxOff, ly: sy + dyOff },
            { lx: sx - w - dxOff, ly: sy + dyOff },
            { lx: sx + dxOff + 14, ly: sy - h * 0.5 },
            { lx: sx - w - dxOff - 14, ly: sy - h * 0.5 },
            { lx: clampX(sx - w * 0.5), ly: sy - h - dyOff - 12 },
            { lx: clampX(sx - w * 0.5), ly: sy + dyOff + 12 },
            { lx: clampX(sx - w * 0.5), ly: sy - h - 10 },
          ]
        : [
            { lx: sx - w * 0.5, ly: sy - h - 8 },
            { lx: sx + 9, ly: sy - h * 0.5 },
            { lx: sx - w - 9, ly: sy - h * 0.5 },
            { lx: sx + 9, ly: sy + 6 },
            { lx: sx - w * 0.5, ly: sy + 10 },
            ...(isPinned || isPinFirst
              ? [
                  { lx: clampX(sx - w * 0.5), ly: clampY(sy - h - 18) },
                  { lx: clampX(sx - w * 0.5), ly: clampY(sy + 18) },
                  { lx: clampX(sx + 18), ly: clampY(sy - h * 0.5) },
                  { lx: clampX(sx - w - 18), ly: clampY(sy - h * 0.5) },
                  { lx: clampX(sx - w * 0.5), ly: clampY(sy - h - 8) },
                ]
              : []),
          ];

      let chosen = null;
      for (const pl of placements) {
        if (
          pl.lx < safeLeft ||
          pl.lx + w > safeRight ||
          pl.ly < safeTop ||
          pl.ly + h > safeBottom
        ) {
          continue;
        }

        const paddedBox = {
          x1: pl.lx - PAD,
          y1: pl.ly - PAD,
          x2: pl.lx + w + PAD,
          y2: pl.ly + h + PAD,
        };

        if (!this._intersectsAny(paddedBox, placedBoxes)) {
          chosen = { lx: Math.round(pl.lx), ly: Math.round(pl.ly), paddedBox };
          break;
        }
      }

      if (!chosen) {
        this._hideItem(item);
        continue;
      }

      placedBoxes.push(chosen.paddedBox);
      placedBoxes.push(dotBox);

      const exactBox = {
        id: item.data.id,
        name: item.data.name,
        tier: item.data.tier,
        isCard: item.isCard,
        x1: chosen.lx,
        y1: chosen.ly,
        x2: chosen.lx + w,
        y2: chosen.ly + h,
      };
      this.acceptedBoxes.push(exactBox);
      item.screenBox = exactBox;

      this._showItem(item, Math.round(sx), Math.round(sy), chosen.lx, chosen.ly, shownCount);
      shownCount++;
    }

    return {
      effectiveGlobalTier,
      shownCount,
    };
  }

  _intersectsAny(box, list) {
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (box.x1 < b.x2 && box.x2 > b.x1 && box.y1 < b.y2 && box.y2 > b.y1) {
        return true;
      }
    }
    return false;
  }

  _showItem(item, sx, sy, lx, ly, orderIdx) {
    item.wasVisible = true;
    item.dot.style.visibility = "visible";
    item.dot.style.opacity = "1";
    item.dot.style.transform = `translate3d(${sx}px, ${sy}px, 0)`;

    item.pill.style.visibility = "visible";
    item.pill.style.opacity = "1";
    item.pill.style.zIndex = String((item.isCard ? 32 : 25) - Math.min(orderIdx, 18));
    item.pill.style.transform = `translate3d(${lx}px, ${ly}px, 0)`;

    if (item.leaderLine && item.leaderCasing) {
      // Connect exact confluence dot (sx, sy) to nearest point on the confluence card border
      const ax = Math.max(lx + 8, Math.min(sx, lx + item.w - 8));
      const ay = Math.max(ly + 6, Math.min(sy, ly + item.h - 6));
      for (const el of [item.leaderCasing, item.leaderLine]) {
        el.setAttribute("x1", String(sx));
        el.setAttribute("y1", String(sy));
        el.setAttribute("x2", String(Math.round(ax)));
        el.setAttribute("y2", String(Math.round(ay)));
        el.style.display = "block";
      }
    }
  }

  _hideItem(item) {
    if (!item.wasVisible && item.pill.style.visibility === "hidden") return;
    item.wasVisible = false;
    item.screenBox = null;
    item.pill.style.opacity = "0";
    item.pill.style.visibility = "hidden";
    item.dot.style.opacity = "0";
    item.dot.style.visibility = "hidden";
    if (item.leaderLine) item.leaderLine.style.display = "none";
    if (item.leaderCasing) item.leaderCasing.style.display = "none";
  }

  getVisibleLabelBoxes() {
    return this.acceptedBoxes;
  }

  dispose() {
    this.container.innerHTML = "";
    if (this.leaderSvg) this.leaderSvg.innerHTML = "";
    this.items = [];
    this.acceptedBoxes = [];
  }
}
