(() => {
  'use strict';

  /**
   * 7 Shipping Containers Inventory & Coordinates (Desktop & Mobile)
   */
  const CONTAINERS = [
    {
      id: 'portfolio',
      desktop: { x: 0.48, y: 0.66, rx: -14, ry: -24, rz: 6 },
      mobile: { x: 0.50, y: 0.64, rx: -14, ry: -20, rz: 5 },
    },
    {
      id: 'work',
      desktop: { x: 0.13, y: 0.86, rx: -16, ry: 28, rz: 16 },
      mobile: { x: 0.17, y: 0.91, rx: -15, ry: 22, rz: 11 },
    },
    {
      id: 'about',
      desktop: { x: 0.36, y: 0.90, rx: -12, ry: -20, rz: -10 },
      mobile: { x: 0.50, y: 0.93, rx: -12, ry: -16, rz: -7 },
    },
    {
      id: 'process',
      desktop: { x: 0.60, y: 0.88, rx: -14, ry: 24, rz: 12 },
      mobile: { x: 0.84, y: 0.90, rx: -14, ry: 20, rz: 9 },
    },
    {
      id: 'toolkit',
      desktop: { x: 0.86, y: 0.86, rx: -16, ry: -30, rz: -14 },
      mobile: { x: 0.20, y: 0.77, rx: -15, ry: -22, rz: -10 },
    },
    {
      id: 'services',
      desktop: { x: 0.25, y: 0.68, rx: -14, ry: 30, rz: -12 },
      mobile: { x: 0.52, y: 0.79, rx: -14, ry: 24, rz: -9 },
    },
    {
      id: 'contact',
      desktop: { x: 0.73, y: 0.68, rx: -14, ry: -26, rz: 16 },
      mobile: { x: 0.82, y: 0.76, rx: -14, ry: -20, rz: 11 },
    },
  ];

  // Timings in ms matching PRD & skill specification
  const TIMING = {
    CLOSE_DOORS: 450,
    RETURN_LOWER: 850,
    RELEASE_FINGERS: 240,
    TRAVERSE: 750,
    DESCEND: 560,
    GRIP: 240,
    LIFT_EXPAND: 950,
    OPEN_DOORS: 750,
  };

  // Must match .scene-3d CSS perspective & perspective-origin (50% 44%)
  const SCENE_PERSPECTIVE = 1650;
  const PERSPECTIVE_ORIGIN_X_RATIO = 0.5;
  const PERSPECTIVE_ORIGIN_Y_RATIO = 0.44;
  const LIFTED_RX = -7;
  const LIFTED_RY = -11;
  const LIFTED_RZ = 0;

  const CLOSE_ACTION = '__close__';

  // DOM References
  const stageEl = document.getElementById('stage');
  const clawRigEl = document.getElementById('clawRig');
  const clawRodEl = document.getElementById('clawRod');
  const navButtons = Array.from(document.querySelectorAll('.nav-btn[data-pick]'));
  const pickTriggers = Array.from(document.querySelectorAll('[data-pick]'));
  const homeTriggers = Array.from(document.querySelectorAll('[data-action="home"]'));

  const containerMap = new Map();
  CONTAINERS.forEach((cfg) => {
    const el = document.getElementById(`container-${cfg.id}`);
    if (!el) return;
    const contentEl = el.querySelector('.container-content');
    const headingEl = el.querySelector('.content-heading');
    const triggerEl = el.querySelector('.container-trigger');
    const doorCloseBtns = Array.from(el.querySelectorAll('.door-close-trigger'));
    containerMap.set(cfg.id, {
      ...cfg,
      el,
      contentEl,
      headingEl,
      triggerEl,
      doorCloseBtns,
    });
  });

  // Reduced motion media query
  const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
  const isReducedMotion = () => reducedMotionQuery.matches;

  // State Machine
  let heldId = null;
  let activeTargetId = null;
  let isAnimating = false;
  let queuedAction = null; // container id string, or CLOSE_ACTION
  let metrics = null;

  /**
   * Utility: async delay respecting prefers-reduced-motion
   */
  function wait(ms) {
    if (isReducedMotion() || ms <= 0) {
      return Promise.resolve();
    }
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Utility: force browser style flush before changing animated properties
   */
  function flushLayout() {
    void stageEl.offsetWidth;
  }

  /**
   * Exact CSS 3D projection of a local point (lx, ly, lz) on a cuboid centered at (tx, ty, 0)
   * rotated by CSS `rotateX(rx) rotateY(ry) rotateZ(rz)` inside `.scene-3d`.
   */
  function projectCorner3D(tx, ty, rxDeg, ryDeg, rzDeg, lx, ly, lz, stageW, stageH) {
    const toRad = Math.PI / 180;
    const rx = rxDeg * toRad;
    const ry = ryDeg * toRad;
    const rz = rzDeg * toRad;

    // 1. rotateZ(rz)
    const cz = Math.cos(rz);
    const sz = Math.sin(rz);
    const x1 = lx * cz - ly * sz;
    const y1 = lx * sz + ly * cz;
    const z1 = lz;

    // 2. rotateY(ry)
    const cy = Math.cos(ry);
    const sy = Math.sin(ry);
    const x2 = x1 * cy + z1 * sy;
    const y2 = y1;
    const z2 = -x1 * sy + z1 * cy;

    // 3. rotateX(rx)
    const cx = Math.cos(rx);
    const sx = Math.sin(rx);
    const x3 = x2;
    const y3 = y2 * cx - z2 * sx;
    const z3 = y2 * sx + z2 * cx;

    // 4. Perspective projection onto .stage 2D plane
    const ox = stageW * PERSPECTIVE_ORIGIN_X_RATIO;
    const oy = stageH * PERSPECTIVE_ORIGIN_Y_RATIO;
    const wx = (tx + x3) - ox;
    const wy = (ty + y3) - oy;
    const scale = SCENE_PERSPECTIVE / (SCENE_PERSPECTIVE - z3);

    return {
      x: ox + wx * scale,
      y: oy + wy * scale,
    };
  }

  /**
   * Compute exact claw carriage X, rod height, and inner finger span for a container
   * so both L-shaped fingers clamp flush against the container's projected left & right corners
   * and the horizontal arms rest directly atop the container roof.
   */
  function getClawGeometryFor(tx, ty, w, h, d, rx, ry, rz, m = metrics) {
    // Project front-top left & right corners (hinge corners)
    const lf = projectCorner3D(tx, ty, rx, ry, rz, -w * 0.5, -h * 0.5, d * 0.5, m.stageW, m.stageH);
    const rf = projectCorner3D(tx, ty, rx, ry, rz, w * 0.5, -h * 0.5, d * 0.5, m.stageW, m.stageH);

    const leftX = Math.min(lf.x, rf.x);
    const rightX = Math.max(lf.x, rf.x);
    const centerX = (leftX + rightX) * 0.5;
    // Exact inner span between the two vertical finger grip pads (flush against outer corners)
    const span = Math.max(40, rightX - leftX);

    // Align bottom of horizontal claw arm flush atop the front top roof edge
    const roofY = (lf.y + rf.y) * 0.5;
    const gripHeadTop = roofY - m.armBottomOffset + 3;
    const rodH = Math.max(14, gripHeadTop - m.carriageBottom);

    return { x: centerX, rodH, span, leftX, rightX, roofY };
  }

  /**
   * Compute responsive stage geometry, cuboid base dimensions (W, H, D),
   * expanded dimensions, perspective-compensated lifted position, and claw constants.
   */
  function computeMetrics() {
    const rect = stageEl.getBoundingClientRect();
    const stageW = Math.max(320, rect.width);
    const stageH = Math.max(460, rect.height);
    const mobile = window.innerWidth <= 700;

    let baseW;
    let baseH;
    let baseD;
    let expandFactor;

    if (mobile) {
      baseW = Math.min(170, stageW * 0.38);
      baseH = baseW * 0.60;
      baseD = baseW * 0.56;
      expandFactor = 2.4;
    } else {
      baseW = Math.min(310, Math.max(200, stageW * 0.20));
      baseH = baseW * 0.43;
      baseD = baseW * 0.40;
      expandFactor = 1.95;
    }

    // Reserve exact room for both vertical finger thicknesses inside viewport on mobile/desktop
    const fingerThick = mobile ? 10 : 14;
    const maxOpenW = mobile ? (stageW - fingerThick * 2 - 22) / 1.06 : (stageW - 96);
    const openW = Math.min(baseW * expandFactor, maxOpenW);
    const actualScale = openW / baseW;
    const openH = baseH * actualScale;
    const openD = baseD * actualScale;

    // Rail & carriage vertical anchor
    // .claw-rig top = 1px; carriage height = 34px (desktop) / 28px (mobile), rod margin-top = -2px
    const carriageBottom = mobile ? 27 : 33;
    // Distance from top of .claw-head to bottom of .finger-arm (top 10 + height 14 = 24 desktop; top 8 + 11 = 19 mobile)
    const armBottomOffset = mobile ? 19 : 24;
    const travelRodH = mobile ? 24 : 34;

    const minLiftedTop = carriageBottom + travelRodH + armBottomOffset + 10;
    const desiredCenterY = stageH * (mobile ? 0.285 : 0.305);
    const liftedY = Math.max(minLiftedTop + openH * 0.5, desiredCenterY);

    // Compensate for rotateY(-11deg) horizontal perspective shift so the projected front
    // of the lifted container AND the claw carriage both sit dead-center at stageW * 0.5
    const rawCenter = stageW * 0.5;
    const probeM = { stageW, stageH, carriageBottom, armBottomOffset };
    const probe = getClawGeometryFor(
      rawCenter,
      liftedY,
      openW,
      openH,
      openD,
      LIFTED_RX,
      LIFTED_RY,
      LIFTED_RZ,
      probeM
    );
    const liftedTx = rawCenter + (rawCenter - probe.x);

    const liftedClaw = getClawGeometryFor(
      liftedTx,
      liftedY,
      openW,
      openH,
      openD,
      LIFTED_RX,
      LIFTED_RY,
      LIFTED_RZ,
      probeM
    );

    return {
      stageW,
      stageH,
      mobile,
      baseW,
      baseH,
      baseD,
      openW,
      openH,
      openD,
      carriageBottom,
      armBottomOffset,
      travelRodH,
      liftedTx,
      liftedY,
      liftedClaw,
    };
  }

  /**
   * Return pile coordinates for a container given current metrics
   */
  function getPilePose(item) {
    const coord = metrics.mobile ? item.mobile : item.desktop;
    const padX = metrics.mobile ? 14 : 48;
    const halfW = metrics.baseW * 0.5;
    const rawX = coord.x * metrics.stageW;
    const tx = Math.min(metrics.stageW - padX - halfW * 0.72, Math.max(padX + halfW * 0.72, rawX));
    const ty = coord.y * metrics.stageH;
    const zIndex = 10 + Math.round(coord.y * 100);
    return {
      tx,
      ty,
      rx: coord.rx,
      ry: coord.ry,
      rz: coord.rz,
      zIndex,
    };
  }

  /**
   * Enable or disable inert on container interior content and door-close buttons
   */
  function setContainerInteractive(item, isOpen) {
    if (isOpen) {
      item.contentEl.removeAttribute('inert');
      item.doorCloseBtns.forEach((btn) => btn.removeAttribute('inert'));
    } else {
      item.contentEl.setAttribute('inert', '');
      item.doorCloseBtns.forEach((btn) => btn.setAttribute('inert', ''));
    }
  }

  /**
   * Apply container CSS variables (real width, height, depth via @property)
   */
  function setContainerPose(item, pose, dims, moveDurMs) {
    const { el } = item;
    el.style.setProperty('--move-dur', `${isReducedMotion() ? 0 : moveDurMs}ms`);
    el.style.setProperty('--tx', `${pose.tx.toFixed(1)}px`);
    el.style.setProperty('--ty', `${pose.ty.toFixed(1)}px`);
    el.style.setProperty('--rx', `${pose.rx}deg`);
    el.style.setProperty('--ry', `${pose.ry}deg`);
    el.style.setProperty('--rz', `${pose.rz}deg`);
    el.style.setProperty('--cw', `${dims.w.toFixed(1)}px`);
    el.style.setProperty('--ch', `${dims.h.toFixed(1)}px`);
    el.style.setProperty('--cd', `${dims.d.toFixed(1)}px`);
    if (typeof pose.zIndex === 'number') {
      el.style.zIndex = String(pose.zIndex);
    }
  }

  /**
   * Update claw rig position, rod height, finger span, and open/closed state
   */
  function setClawState({ x, rodH, span, fingersOpen, xDur = 0, rodDur = 0, spanDur = 0 }) {
    const reduced = isReducedMotion();
    clawRigEl.style.setProperty('--claw-x-dur', `${reduced ? 0 : xDur}ms`);
    clawRigEl.style.setProperty('--claw-span-dur', `${reduced ? 0 : spanDur}ms`);
    clawRodEl.style.setProperty('--rod-dur', `${reduced ? 0 : rodDur}ms`);

    if (typeof x === 'number') {
      clawRigEl.style.transform = `translate3d(${x.toFixed(1)}px, 0, 0)`;
    }
    if (typeof rodH === 'number') {
      clawRodEl.style.setProperty('--rod-h', `${rodH.toFixed(1)}px`);
    }
    if (typeof span === 'number') {
      clawRigEl.style.setProperty('--claw-span', `${span.toFixed(1)}px`);
    }
    if (typeof fingersOpen === 'boolean') {
      clawRigEl.classList.toggle('is-open-fingers', fingersOpen);
    }
  }

  /**
   * Sync active navbar button highlight & toggle state
   */
  function updateActiveNav(activeId) {
    navButtons.forEach((btn) => {
      const isMatch = activeId !== null && btn.dataset.pick === activeId;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-pressed', isMatch ? 'true' : 'false');
      if (isMatch) {
        btn.setAttribute('aria-current', 'true');
      } else {
        btn.removeAttribute('aria-current');
      }
    });
  }

  /**
   * Position all containers & claw cleanly for current viewport (on init and resize)
   */
  function layoutScene(immediate = true) {
    metrics = computeMetrics();
    const baseDims = { w: metrics.baseW, h: metrics.baseH, d: metrics.baseD };
    const openDims = { w: metrics.openW, h: metrics.openH, d: metrics.openD };
    const dur = immediate ? 0 : 280;

    containerMap.forEach((item) => {
      if (item.id === heldId && !isAnimating) {
        setContainerPose(
          item,
          {
            tx: metrics.liftedTx,
            ty: metrics.liftedY,
            rx: LIFTED_RX,
            ry: LIFTED_RY,
            rz: LIFTED_RZ,
            zIndex: 300,
          },
          openDims,
          dur
        );
      } else if (item.id !== heldId) {
        const pile = getPilePose(item);
        setContainerPose(item, pile, baseDims, dur);
      }
    });

    if (!isAnimating) {
      if (heldId) {
        setClawState({
          x: metrics.liftedClaw.x,
          rodH: metrics.liftedClaw.rodH,
          span: metrics.liftedClaw.span,
          fingersOpen: false,
          xDur: dur,
          rodDur: dur,
          spanDur: dur,
        });
      } else {
        setClawState({
          x: metrics.stageW * 0.5,
          rodH: metrics.travelRodH,
          span: metrics.baseW * 1.06,
          fingersOpen: true,
          xDur: dur,
          rodDur: dur,
          spanDur: dur,
        });
      }
    }
  }

  /**
   * Instant return to closed idle home state (prefers-reduced-motion: reduce)
   */
  function runInstantClose() {
    if (!heldId) return;
    const prev = containerMap.get(heldId);
    const baseDims = { w: metrics.baseW, h: metrics.baseH, d: metrics.baseD };

    if (prev) {
      prev.el.classList.remove('is-open', 'is-held', 'is-closing');
      setContainerInteractive(prev, false);
      setContainerPose(prev, getPilePose(prev), baseDims, 0);
    }

    heldId = null;
    updateActiveNav(null);
    setClawState({
      x: metrics.stageW * 0.5,
      rodH: metrics.travelRodH,
      span: metrics.baseW * 1.06,
      fingersOpen: true,
      xDur: 0,
      rodDur: 0,
      spanDur: 0,
    });

    if (prev && prev.triggerEl && document.body.classList.contains('using-keyboard')) {
      prev.triggerEl.focus({ preventScroll: true });
    }
  }

  /**
   * Instant pick & open path (prefers-reduced-motion: reduce)
   */
  function runInstantPick(targetId) {
    const target = containerMap.get(targetId);
    if (!target) return;

    const baseDims = { w: metrics.baseW, h: metrics.baseH, d: metrics.baseD };
    const openDims = { w: metrics.openW, h: metrics.openH, d: metrics.openD };

    if (heldId && heldId !== targetId) {
      const prev = containerMap.get(heldId);
      if (prev) {
        prev.el.classList.remove('is-open', 'is-held', 'is-closing');
        setContainerInteractive(prev, false);
        setContainerPose(prev, getPilePose(prev), baseDims, 0);
      }
    }

    heldId = targetId;
    updateActiveNav(targetId);

    target.el.classList.remove('is-closing');
    target.el.classList.add('is-held', 'is-open');
    setContainerPose(
      target,
      {
        tx: metrics.liftedTx,
        ty: metrics.liftedY,
        rx: LIFTED_RX,
        ry: LIFTED_RY,
        rz: LIFTED_RZ,
        zIndex: 300,
      },
      openDims,
      0
    );
    setClawState({
      x: metrics.liftedClaw.x,
      rodH: metrics.liftedClaw.rodH,
      span: metrics.liftedClaw.span,
      fingersOpen: false,
      xDur: 0,
      rodDur: 0,
      spanDur: 0,
    });

    setContainerInteractive(target, true);
    if (target.headingEl) {
      target.headingEl.focus({ preventScroll: true });
    }
  }

  /**
   * Shared Step 1: Close & return currently held container back to its pile slot
   */
  async function returnHeldContainer() {
    if (!heldId) return null;
    const prev = containerMap.get(heldId);
    if (!prev) {
      heldId = null;
      return null;
    }

    const baseDims = { w: metrics.baseW, h: metrics.baseH, d: metrics.baseD };

    // 1a. Close doors (0.45s) & mark interior + door close buttons inert
    setContainerInteractive(prev, false);
    prev.el.classList.add('is-closing');
    prev.el.classList.remove('is-open');
    await wait(TIMING.CLOSE_DOORS);
    prev.el.classList.remove('is-closing');

    // 1b. Lower back to pile slot while shrinking back to pile dimensions (0.85s)
    const prevPile = getPilePose(prev);
    const prevClaw = getClawGeometryFor(
      prevPile.tx,
      prevPile.ty,
      metrics.baseW,
      metrics.baseH,
      metrics.baseD,
      prevPile.rx,
      prevPile.ry,
      prevPile.rz
    );

    setContainerPose(prev, { ...prevPile, zIndex: 290 }, baseDims, TIMING.RETURN_LOWER);
    setClawState({
      x: prevClaw.x,
      rodH: prevClaw.rodH,
      span: prevClaw.span,
      fingersOpen: false,
      xDur: TIMING.RETURN_LOWER,
      rodDur: TIMING.RETURN_LOWER,
      spanDur: TIMING.RETURN_LOWER,
    });
    await wait(TIMING.RETURN_LOWER);

    // 1c. Restore pile z-index & open fingers to release
    prev.el.style.zIndex = String(prevPile.zIndex);
    prev.el.classList.remove('is-held');
    heldId = null;
    updateActiveNav(null);

    setClawState({
      fingersOpen: true,
      rodH: metrics.travelRodH,
      rodDur: TIMING.RELEASE_FINGERS,
    });
    await wait(TIMING.RELEASE_FINGERS);

    return prev;
  }

  /**
   * Drain latest queued action (either another container pick or close-to-home)
   */
  async function drainQueue() {
    if (queuedAction === null) {
      isAnimating = false;
      return;
    }
    const next = queuedAction;
    queuedAction = null;

    if (next === CLOSE_ACTION) {
      if (heldId !== null) {
        await runCloseSequence();
      } else {
        isAnimating = false;
      }
      return;
    }

    if (next !== heldId) {
      await runPickSequence(next);
    } else {
      isAnimating = false;
    }
  }

  /**
   * Close open container, return it to pile, and return claw to idle home center
   */
  async function runCloseSequence() {
    if (!heldId) {
      activeTargetId = null;
      isAnimating = false;
      return;
    }

    if (isReducedMotion()) {
      activeTargetId = null;
      runInstantClose();
      return;
    }

    activeTargetId = null;
    isAnimating = true;
    const prev = await returnHeldContainer();

    // If another container was queued during return, skip idle centering and go straight to it
    if (queuedAction !== null && queuedAction !== CLOSE_ACTION) {
      await drainQueue();
      return;
    }

    // Glide claw smoothly back to idle center with open fingers
    setClawState({
      x: metrics.stageW * 0.5,
      rodH: metrics.travelRodH,
      span: metrics.baseW * 1.06,
      fingersOpen: true,
      xDur: 550,
      rodDur: 240,
      spanDur: 240,
    });
    await wait(550);

    if (prev && prev.triggerEl && document.body.classList.contains('using-keyboard')) {
      prev.triggerEl.focus({ preventScroll: true });
    }

    await drainQueue();
  }

  /**
   * Full 7-Step Mechanical Pick & Open State Machine
   */
  async function runPickSequence(targetId) {
    const target = containerMap.get(targetId);
    if (!target) return;

    if (isReducedMotion()) {
      activeTargetId = targetId;
      runInstantPick(targetId);
      return;
    }

    activeTargetId = targetId;
    isAnimating = true;
    const openDims = { w: metrics.openW, h: metrics.openH, d: metrics.openD };

    // STEP 1: Return Held Container (if any)
    if (heldId && heldId !== targetId) {
      await returnHeldContainer();
    }

    // Recompute exact 3D-projected claw target for target pile container
    const targetPile = getPilePose(target);
    const targetClaw = getClawGeometryFor(
      targetPile.tx,
      targetPile.ty,
      metrics.baseW,
      metrics.baseH,
      metrics.baseD,
      targetPile.rx,
      targetPile.ry,
      targetPile.rz
    );

    // STEP 2: Traverse Rail horizontally above target container (0.75s) with fingers open
    setClawState({
      x: targetClaw.x,
      rodH: metrics.travelRodH,
      span: targetClaw.span,
      fingersOpen: true,
      xDur: TIMING.TRAVERSE,
      rodDur: 240,
      spanDur: 240,
    });
    await wait(TIMING.TRAVERSE);

    // STEP 3: Descend chrome rod onto target container roof (0.56s)
    setClawState({
      rodH: targetClaw.rodH,
      rodDur: TIMING.DESCEND,
    });
    await wait(TIMING.DESCEND);

    // STEP 4: Grip — close fingers flush against both container ends (0.24s)
    setClawState({
      fingersOpen: false,
    });
    await wait(TIMING.GRIP);

    // STEP 5: Lift & Expand to top-center of stage (0.95s) via CSS @property dimensions
    heldId = targetId;
    updateActiveNav(targetId);
    target.el.classList.add('is-held');
    flushLayout();

    setContainerPose(
      target,
      {
        tx: metrics.liftedTx,
        ty: metrics.liftedY,
        rx: LIFTED_RX,
        ry: LIFTED_RY,
        rz: LIFTED_RZ,
        zIndex: 300,
      },
      openDims,
      TIMING.LIFT_EXPAND
    );
    setClawState({
      x: metrics.liftedClaw.x,
      rodH: metrics.liftedClaw.rodH,
      span: metrics.liftedClaw.span,
      fingersOpen: false,
      xDur: TIMING.LIFT_EXPAND,
      rodDur: TIMING.LIFT_EXPAND,
      spanDur: TIMING.LIFT_EXPAND,
    });
    await wait(TIMING.LIFT_EXPAND);

    // STEP 6: Swing Doors Open (-122deg / +122deg) & Reveal Content (0.75s)
    setContainerInteractive(target, true);
    target.el.classList.add('is-open');
    await wait(TIMING.OPEN_DOORS);

    // STEP 7: Focus Management — move focus to opened container's heading
    if (target.headingEl) {
      target.headingEl.focus({ preventScroll: true });
    }

    await drainQueue();
  }

  /**
   * Public entry point to pick (or toggle-close from navbar) a container
   */
  function requestPick(targetId, allowToggle = false) {
    if (!containerMap.has(targetId)) return;

    if (isAnimating) {
      if (
        allowToggle &&
        (queuedAction === targetId || (queuedAction === null && activeTargetId === targetId))
      ) {
        queuedAction = CLOSE_ACTION;
      } else {
        queuedAction = targetId;
      }
      return;
    }

    if (heldId === targetId) {
      if (allowToggle) {
        runCloseSequence();
        return;
      }
      const current = containerMap.get(targetId);
      if (current && current.headingEl) {
        current.headingEl.focus({ preventScroll: true });
      }
      return;
    }

    runPickSequence(targetId);
  }

  /**
   * Public entry point to close currently open container and return to idle depot home
   */
  function requestClose() {
    if (isAnimating) {
      queuedAction = CLOSE_ACTION;
      return;
    }
    if (!heldId) return;
    runCloseSequence();
  }

  // Bind container triggers and navbar buttons (navbar buttons toggle closed if already active)
  pickTriggers.forEach((el) => {
    el.addEventListener('click', (event) => {
      const targetId = el.dataset.pick;
      if (!targetId) return;
      if (el.tagName === 'A') {
        event.preventDefault();
      }
      const isNavBtn = el.classList.contains('nav-btn');
      requestPick(targetId, isNavBtn);
    });
  });

  // Bind brand logo -> close open container & return to home
  homeTriggers.forEach((el) => {
    el.addEventListener('click', (event) => {
      event.preventDefault();
      requestClose();
    });
  });

  // Bind clicking either open door (left or right) to close & return container
  containerMap.forEach((item) => {
    item.doorCloseBtns.forEach((btn) => {
      btn.addEventListener('click', (event) => {
        event.stopPropagation();
        if (heldId === item.id && item.el.classList.contains('is-open')) {
          requestClose();
        }
      });
    });
  });

  // Track keyboard vs pointer modality; Escape closes open container back to home
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Tab' || event.key === 'Enter' || event.key === ' ' || event.key === 'Escape') {
      document.body.classList.add('using-keyboard');
    }
    if (event.key === 'Escape' && heldId) {
      event.preventDefault();
      requestClose();
    }
  });

  window.addEventListener('pointerdown', () => {
    document.body.classList.remove('using-keyboard');
  });

  // Recalculate dimensions & coordinates dynamically on resize
  let resizeRaf = 0;
  window.addEventListener('resize', () => {
    if (resizeRaf) cancelAnimationFrame(resizeRaf);
    resizeRaf = requestAnimationFrame(() => {
      layoutScene(true);
    });
  });

  // Initial closed home layout (no auto-pick on load)
  updateActiveNav(null);
  layoutScene(true);
  window.addEventListener('load', () => {
    layoutScene(true);
  });
})();
