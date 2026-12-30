(() => {
  'use strict';

  const D = window.WW3_DATA;
  const UNITS = D.unitTypes;
  const UNIT_ORDER = ['INF', 'ARM', 'FTR', 'BOM', 'TRN', 'CAR', 'DES', 'SUB', 'BTL'];
  const TURN_ORDER = D.turnOrder; // ['GER', 'FRA', 'IT', 'RUS', 'JAP', 'UK', 'USA'] (verified in winwar2.exe seg6:0x3079)
  const SAVE_KEY = 'winwar2_v3_web_save_v1';

  const SND = {};
  const SFX_NAMES = ['aafire', 'blast', 'bomb', 'bombard', 'conquer', 'ding', 'drum', 'explosio', 'goodmov'];
  let bgm = null;
  let bgmStarted = false;

  let state = null;
  let tileByCode = {};
  let zoneEls = {};
  let zoneCloneEls = {};
  let wrappingScroll = false;
  let zoom = 0.65;
  let selectedCode = null;
  let actionMode = null; // null | 'bombard' | 'airstrike'
  let aiBusy = false;
  let toastTimer = null;
  let dragState = { active: false, moved: false, sx: 0, sy: 0, sl: 0, st: 0 };

  function initAudio() {
    SFX_NAMES.forEach(n => {
      const a = new Audio(`assets/${n}.wav`);
      a.preload = 'auto';
      SND[n] = a;
    });
    bgm = new Audio('assets/fingal.mp3');
    bgm.loop = true;
    bgm.volume = 0.45;
    bgm.preload = 'auto';
  }

  const lastSfxAt = {};
  let aiSilent = false;
  const seaSafeRectCache = {};

  function playSfx(name) {
    if (!state || !state.options.sound || aiSilent) return;
    const now = Date.now();
    if (lastSfxAt[name] && now - lastSfxAt[name] < 60) return;
    lastSfxAt[name] = now;
    const a = SND[name];
    if (!a) return;
    try {
      const c = a.cloneNode();
      c.volume = 0.65;
      c.play().catch(() => {});
    } catch (_) {}
  }

  const UNIT_DESCS = {
    INF: 'The Attack/Defense strength of Land Units is halved when they strike Air Units. Two Infantry Units or one Armor Unit can be loaded onto a single Transport.',
    ARM: 'Faster, harder-hitting Land Unit (Move 2). One Armor Unit can be loaded onto a single Transport. Attack strength is halved against Air Units.',
    FTR: 'Fast Air Unit (Move 4). Must end its turn on a friendly Air Strip or Carrier (4 per Carrier). Germany pays 5 RP instead of 6.',
    BOM: 'Long-range Strategic Bomber (Move 6). Can perform Strategic Bombing or drop an Atomic Bomb. Must land on a friendly Air Strip. Germany pays 10 RP.',
    TRN: 'Amphibious Transport (Move 2). Can carry 2 Infantry or 1 Armor across sea zones. Japan pays 3 RP instead of 4.',
    CAR: 'Aircraft Carrier (Move 2). Acts as a floating landing base for up to 4 friendly Fighters.',
    DES: 'Fast Escort Warship (Move 3). Cost-effective surface combatant for screening fleets and hunting enemy raiders.',
    SUB: 'Submarine (Move 2). First strike prevents counterattack. Attackers hitting subs have Attack halved. Blockades enemy ports! Germany pays 5 RP.',
    BTL: 'Heavy Capital Ship (Move 2). Can conduct Shore Bombardment against adjacent enemy land forces once per turn.',
  };

  function syncAudioUI() {
    const mOn = !!state?.options.music;
    const sOn = !!state?.options.sound;
    const aOn = !!state?.options.autoScroll;
    const rOn = !!state?.options.autoReserve;
    document.getElementById('chk-music').textContent = mOn ? '✓' : '';
    document.getElementById('chk-sound').textContent = sOn ? '✓' : '';
    document.getElementById('chk-drag').textContent = state?.options.dragScroll ? '✓' : '';
    document.getElementById('chk-autoreserve').textContent = rOn ? '✓' : '';
    document.getElementById('chk-auto').textContent = aOn ? '✓' : '';
    const icAuto = document.getElementById('ic-auto');
    if (icAuto) icAuto.src = rOn ? 'assets/imAutoOn.png' : 'assets/imAutoOff.png';
    const icWav = document.getElementById('ic-wav');
    if (icWav) icWav.src = sOn ? 'assets/imWavOn.png' : 'assets/imWavOff.png';
    const icMusic = document.getElementById('ic-music');
    if (icMusic) icMusic.src = mOn ? 'assets/imMusicOn.png' : 'assets/imMusicOff.png';
    if (bgm) {
      if (mOn) bgm.play().then(() => { bgmStarted = true; }).catch(() => {});
      else bgm.pause();
    }
  }

  // --- State initialization ---
  // Binary-verified in winwar2.exe seg1:0x060c..0x074b (UnitCost + Events 9/A/B)
  function unitCost(nationId, code) {
    const ut = UNITS[code];
    let c = (ut.costBy && ut.costBy[nationId] !== undefined) ? ut.costBy[nationId] : ut.cost;
    if (state) {
      if (state.activeEventId === '9' && nationId === 'UK') c *= 2;
      if (state.activeEventId === 'A' && nationId === 'RUS') c = Math.trunc(c / 2);
      if (state.activeEventId === 'B' && nationId === 'RUS') c *= 3;
    }
    return Math.max(1, c);
  }
  function unitMove(nationId, code) {
    let mv = UNITS[code].move;
    if (state && nationId === 'GER') {
      if (code === 'FTR' && state.gerFtrBonus) mv += 1;
      if (code === 'BOM' && state.gerBomBonus) mv += 1;
    }
    return mv;
  }
  // Binary-verified in winwar2.exe seg1:0x09b3..0x0a78 (UnitAtk + Event D + Event Q CODES.BMP)
  function unitAtk(nationId, code) {
    let atk = UNITS[code].atk;
    if (state && nationId === 'GER' && code === 'FTR' && state.gerFtrBonus) atk += 10;
    if (state && nationId === 'USA' && state.usaCodeBonus && UNITS[code].cls === 'sea') atk += 10;
    return atk;
  }
  // Binary-verified in winwar2.exe seg1:0x0af5..0x0bba (UnitDef + Event D + Event Q CODES.BMP)
  function unitDef(nationId, code) {
    let def = UNITS[code].def;
    if (state && nationId === 'GER' && code === 'FTR' && state.gerFtrBonus) def += 10;
    if (state && nationId === 'USA' && state.usaCodeBonus && UNITS[code].cls === 'sea') def += 10;
    return def;
  }
  // Binary-verified in winwar2.exe seg2:0x1eb0..0x1ef6 & seg2:0x1b31 (100.0f)
  function calcMoveCost(moving, natId) {
    let sum = 0;
    for (const u of moving) {
      if (u.count > 0) sum += unitCost(natId, u.code) * u.count;
    }
    return +(sum / 100).toFixed(4);
  }

  function makeInitialState(cfg) {
    const nations = {};
    Object.values(D.nations).forEach(n => {
      nations[n.id] = {
        id: n.id,
        name: n.name,
        side: n.side,
        flag: n.flag,
        color: n.color,
        commit: n.commit, // USA=0.4, RUS=0.6
        human: cfg?.humans ? !!cfg.humans[n.id] : (n.id === 'GER'),
        resources: 0,
        turnStartResources: 0,
        grantedPending: 0,
        atomicProgress: 0,
        atomicTurns: 0,
        atomicSpentThisTurn: 0,
        hasAtomBomb: false,
        prodHistory: [],
        lastProd: null,
        attackedByAxis: false,
      };
    });

    const tiles = D.tiles.map(t => {
      const units = (t.units || []).map(u => ({
        uid: Math.random().toString(36).slice(2, 9),
        nation: u.nation,
        code: u.code,
        count: u.count,
        move: UNITS[u.code].move,
        active: true,
        bombed: false,
      }));
      return {
        ...t,
        origValue: t.origValue > 0 ? t.origValue : t.value,
        units,
        unitsBuilt: 0,
        bombDamage: 0,
        bombarded: false,
      };
    });

    return {
      turn: 1,
      turnIdx: 0, // GER
      freeForAll: !!cfg?.freeForAll,
      alliedProdMult: cfg?.alliedProd ?? 1.0,
      axisProdMult: cfg?.axisProd ?? 1.0,
      alliedRandom: cfg?.alliedRandom ?? 5.0,
      axisRandom: cfg?.axisRandom ?? 5.0,
      aiLevel: cfg?.aiLevel || 'normal',
      stealthSubs: !!cfg?.stealthSubs,
      vichyFrance: false,
      gerFtrBonus: false,
      gerBomBonus: false,
      usaCodeBonus: false,
      v2Rockets: false,
      englandBombedThisRound: 0,
      ussrNoNeutrals: false,
      activeEventId: null,
      axisStartScore: tiles.reduce((s, t) => s + (t.kind === 'land' && nations[t.nation]?.side === 'axis' ? (t.origValue > 0 ? t.origValue : t.value) : 0), 0),
      winner: null,
      nations,
      tiles,
      scores: [], // {turn, allies, axis, byNation}
      options: {
        music: state ? state.options.music : true,
        sound: state ? state.options.sound : true,
        dragScroll: true,
        autoScroll: true,
        autoReserve: state ? !!state.options.autoReserve : false,
        autoCloseAI: state ? !!state.options.autoCloseAI : false,
      },
      msg: 'New game started! Germany moves first.',
    };
  }

  function rebuildTileIndex() {
    tileByCode = {};
    state.tiles.forEach(t => { tileByCode[t.code] = t; });
  }

  function curNationId() { return TURN_ORDER[state.turnIdx]; }
  function curNation() { return state.nations[curNationId()]; }
  function sideOf(nid) { return state.nations[nid]?.side || 'neutral'; }

  function isHostile(n1, n2) {
    if (n1 === n2) return false;
    if (sideOf(n1) === 'neutral' || sideOf(n2) === 'neutral') return false;
    if (state.freeForAll) return true;
    return sideOf(n1) !== sideOf(n2);
  }

  // Verified in winwar2.exe seg1:0x02f9 (CanAttackNeutral)
  function canAttackNeutral(natId) {
    if (state.freeForAll) return true;
    if (sideOf(natId) === 'axis') return true;
    if (natId === 'RUS' && !state.ussrNoNeutrals) return true;
    return false;
  }

  // Use origValue so Atomic Bombing doesn't distort victory scoring (v3.03 rule in TFRMSPLASH.txt)
  function scoreVal(t) { return t.origValue > 0 ? t.origValue : t.value; }
  function axisScore() {
    return state.tiles.reduce((s, t) => s + (t.kind === 'land' && sideOf(t.nation) === 'axis' ? scoreVal(t) : 0), 0);
  }
  function alliesScore() {
    return state.tiles.reduce((s, t) => s + (t.kind === 'land' && sideOf(t.nation) === 'allies' ? scoreVal(t) : 0), 0);
  }

  function setMsg(txt) {
    state.msg = txt;
    if (aiSilent) return;
    const el = document.getElementById('sb-msg');
    if (el) el.textContent = txt;
  }

  function showToast(txt, ms = 2400) {
    const el = document.getElementById('toast');
    el.textContent = txt;
    el.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = 'none'; }, ms);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    document.getElementById('toast').style.display = 'none';
  }

  // --- Economy / Production ---
  function runProduction(nid) {
    const n = state.nations[nid];
    // Binary-verified in winwar2.exe seg1:0x26c7..0x280d:
    // US/USSR commitment rises when Axis exceeds starting score:
    // round(50 * axisNow / axisStart) - (USA ? 10 : 15) + Random(5), capped at 100%, never decreases.
    if (nid === 'USA' || nid === 'RUS') {
      if (n.commit < 1.0 && !n.attackedByAxis) {
        const axNow = axisScore();
        const axStart = state.axisStartScore || 67;
        if (axNow > axStart) {
          let nc = Math.round((axNow / axStart) * 50) - 10;
          if (nid === 'RUS') nc -= 5;
          nc += Math.floor(Math.random() * 5);
          nc = Math.min(100, nc);
          if (nc / 100 > n.commit) n.commit = +(nc / 100).toFixed(2);
        }
      }
    }

    const mult = n.side === 'axis' ? state.axisProdMult : state.alliedProdMult;
    let gross = 0, bombRepair = 0, blockaded = 0;

    state.tiles.forEach(t => {
      if (t.kind !== 'land' || t.nation !== nid) return;
      let v = t.value * mult * n.commit;
      // Event N (SYRIA.BMP, seg1:0x28b5): doubles French tile production this turn
      if (state.activeEventId === 'N' && nid === 'FRA') v += t.value;
      if (t.bombDamage > 0) {
        const rep = Math.min(v, t.bombDamage);
        bombRepair += rep;
        v -= rep;
        t.bombDamage = Math.max(0, +(t.bombDamage - rep).toFixed(1));
      }
      // Binary-verified in winwar2.exe seg1:0x2900..0x2987:
      // Each hostile SUB in the port sea zone rolls Random(100) > 50 (~49%) to blockade 1 RP.
      if (t.port && tileByCode[t.port]) {
        const portTile = tileByCode[t.port];
        const enemySubs = portTile.units.reduce((a, u) => a + (u.code === 'SUB' && isHostile(nid, u.nation) ? u.count : 0), 0);
        if (enemySubs > 0) {
          let bl = 0;
          for (let s = 0; s < enemySubs; s++) {
            if (Math.floor(Math.random() * 100) > 50) bl++;
          }
          bl = Math.min(Math.floor(v), bl);
          blockaded += bl;
          v -= bl;
        }
      }
      gross += Math.max(0, v);
      t.unitsBuilt = 0;
      t.bombarded = false;
    });
    // Event G (UBOAT.BMP, seg1:0x2a94..0x2abb): doubles total blockaded RP for Allied nations
    if (state.activeEventId === 'G' && n.side === 'allies') {
      const extraBl = Math.min(Math.floor(gross), blockaded);
      blockaded += extraBl;
      gross -= extraBl;
    }
    // Binary-verified in winwar2.exe seg1:0x2b28..0x2b9f:
    // Vichy France transfers 50% of France's net post-repair/post-blockade production to Germany
    // (stops double-repairing FRA bomb damage during GER's turn).
    const gerHoldsFrance = tileByCode.FRA && tileByCode.FRA.nation === 'GER';
    if (nid === 'FRA' && state.vichyFrance && gerHoldsFrance) {
      const vichyTax = Math.floor(gross / 2);
      gross -= vichyTax;
      state.nations.GER.resources = +(state.nations.GER.resources + vichyTax).toFixed(2);
    }

    // Reset units for this nation
    state.tiles.forEach(t => {
      t.units.forEach(u => {
        if (u.nation === nid) {
          u.move = unitMove(nid, u.code);
          u.active = true;
          u.bombed = false;
        }
      });
    });

    const prev = +n.resources.toFixed(2);
    const granted = Math.round(n.grantedPending || 0);
    n.grantedPending = 0;
    const netProd = Math.round(gross);
    n.resources = Math.max(0, +(prev + netProd + granted).toFixed(2));
    n.turnStartResources = Math.round(n.resources);
    n.atomicSpentThisTurn = 0;

    n.prodHistory.push(netProd);
    n.lastProd = {
      turn: state.turn,
      prev,
      gross: Math.round(gross + bombRepair + blockaded),
      bombRepair: Math.round(bombRepair),
      blockaded: Math.round(blockaded),
      net: netProd,
      granted,
      commitPct: Math.round(n.commit * 100),
      total: Math.round(n.resources),
    };
  }

  // --- Unit Helpers ---
  function unitsOf(tile, nationId, onlyActive = false) {
    return tile.units.filter(u => u.nation === nationId && u.count > 0 && (!onlyActive || u.active));
  }

  // Stealth Submarines (3.10 optional rule): enemy SUBs are hidden until battle!
  function isUnitVisibleTo(u, viewerNatId) {
    if (!state.stealthSubs || u.code !== 'SUB') return true;
    if (u.nation === viewerNatId) return true;
    if (!state.freeForAll && sideOf(u.nation) === sideOf(viewerNatId)) return true;
    return false;
  }

  function visibleEnemyUnitsOf(tile, nationId) {
    return enemyUnitsOf(tile, nationId).filter(u => isUnitVisibleTo(u, nationId));
  }

  function enemyUnitsOf(tile, nationId) {
    return tile.units.filter(u => u.count > 0 && isHostile(nationId, u.nation));
  }

  function neutralUnitsOf(tile, nationId) {
    return tile.units.filter(u => u.count > 0 && sideOf(u.nation) === 'neutral' && u.nation !== nationId);
  }

  function minMove(arr) {
    if (!arr.length) return 0;
    return Math.min(...arr.map(u => u.move));
  }

  function mergeUnit(tile, entry) {
    if (entry.count <= 0) return;
    const existing = tile.units.find(u =>
      u.nation === entry.nation &&
      u.code === entry.code &&
      u.active === entry.active &&
      Math.abs(u.move - entry.move) < 0.01 &&
      !!u.bombed === !!entry.bombed
    );
    if (existing) existing.count += entry.count;
    else tile.units.push({ ...entry, uid: Math.random().toString(36).slice(2, 9) });
  }

  function cleanupTile(tile) {
    tile.units = tile.units.filter(u => u.count > 0);
  }

  function sinkExcessEmbarked(tile) {
    if (!tile || tile.kind !== 'sea') return 0;
    let sunk = 0;
    TURN_ORDER.forEach(nid => {
      let excess = landWeight(tile, nid) - transportCapacity(tile, nid);
      if (excess <= 0) return;
      const pool = tile.units
        .filter(u => u.nation === nid && (u.code === 'INF' || u.code === 'ARM') && u.count > 0)
        .sort((a, b) => (a.code === 'ARM' ? -1 : 1) - (b.code === 'ARM' ? -1 : 1));
      for (const u of pool) {
        if (excess <= 0) break;
        const wt = u.code === 'ARM' ? 2 : 1;
        const kill = Math.min(u.count, Math.ceil(excess / wt));
        u.count -= kill;
        excess -= kill * wt;
        sunk += kill;
      }
    });
    cleanupTile(tile);
    return sunk;
  }

  function transportCapacity(tile, nationId) {
    const trns = tile.units.reduce((a, u) => a + (u.nation === nationId && u.code === 'TRN' ? u.count : 0), 0);
    return trns * 2; // 2 INF or 1 ARM
  }
  function landWeight(tile, nationId) {
    return tile.units.reduce((a, u) => {
      if (u.nation !== nationId) return a;
      if (u.code === 'INF') return a + u.count;
      if (u.code === 'ARM') return a + u.count * 2;
      return a;
    }, 0);
  }

  function canMove(srcTile, dstTile, movingUnits, nationId) {
    if (!movingUnits.length) return { ok: false, reason: 'No active units selected.' };
    if (!srcTile.adjacent.includes(dstTile.code)) return { ok: false, reason: 'Not adjacent.' };

    const hasLand = movingUnits.some(u => UNITS[u.code].cls === 'land');
    const hasSea = movingUnits.some(u => UNITS[u.code].cls === 'sea');
    const allAir = movingUnits.every(u => UNITS[u.code].cls === 'air');
    const movingTrnCap = movingUnits.reduce((a, u) => a + (u.code === 'TRN' ? u.count * 2 : 0), 0);
    const movingLandW = movingUnits.reduce((a, u) => a + (u.code === 'INF' ? u.count : (u.code === 'ARM' ? u.count * 2 : 0)), 0);

    // When sailing embarked land units aboard moving Transports, check the carrier's move points
    if (srcTile.kind === 'sea' && dstTile.kind === 'sea' && hasLand && movingTrnCap >= movingLandW) {
      const carriers = movingUnits.filter(u => UNITS[u.code].cls !== 'land');
      if (!carriers.length || minMove(carriers) < 1) {
        return { ok: false, reason: 'Not enough movement points.' };
      }
    } else if (minMove(movingUnits) < 1) {
      return { ok: false, reason: 'Not enough movement points.' };
    }

    if (hasSea && dstTile.kind === 'land') {
      return { ok: false, reason: 'Sea units can only move into sea zones.' };
    }
    if (hasLand && dstTile.kind === 'sea') {
      // Include capacity of Transports sailing WITH this group!
      const cap = transportCapacity(dstTile, nationId) + movingTrnCap;
      const used = landWeight(dstTile, nationId);
      if (cap - used < movingLandW) {
        const free = Math.max(0, transportCapacity(dstTile, nationId) - used);
        return { ok: false, reason: `Need enough Transports in ${dstTile.code} (free capacity: ${free} Inf-slots).` };
      }
    }
    // Air units can fly over enemy zones unless attacking!
    return { ok: true, allAir, hasLand };
  }

  // --- Combat (exact v3.07 rules from TFRMBUILD.txt & winwar2.exe!) ---
  function resolveBattle(attNat, attUnits, defTile, opts = {}) {
    const isDef = (u) => u.count > 0 && (
      opts.neutralTarget ? (sideOf(u.nation) === 'neutral' && u.nation !== attNat) : isHostile(attNat, u.nation)
    );
    const defUnits = defTile.units.filter(isDef);
    if (!defUnits.length) return null;

    // Trigger national commitment to 100% if Axis attacks USA or USSR
    if (sideOf(attNat) === 'axis') {
      defUnits.forEach(d => {
        if ((d.nation === 'USA' || d.nation === 'RUS') && state.nations[d.nation].commit < 1.0) {
          state.nations[d.nation].commit = 1.0;
          state.nations[d.nation].attackedByAxis = true;
          showToast(`${state.nations[d.nation].name} attacked! National Commitment jumped to 100%!`, 3200);
        }
      });
    }

    const flatten = (arr) => {
      const out = [];
      arr.forEach(u => {
        for (let i = 0; i < u.count; i++) out.push({ ref: u, code: u.code, nation: u.nation, dead: false, subKill: false });
      });
      return out;
    };

    // Binary-verified in winwar2.exe seg2:0x0d58 (Battle):
    // When a side has sea units (class 2, mask 4), its land units (INF/ARM aboard Transports)
    // are excluded from combat (neither fire nor take direct hits; only lost if their TRN sinks).
    const attHasSea = attUnits.some(u => u.count > 0 && UNITS[u.code].cls === 'sea');
    const defHasSea = !opts.amphibious && defUnits.some(u => u.count > 0 && UNITS[u.code].cls === 'sea');
    const attFighters = attHasSea ? attUnits.filter(u => UNITS[u.code].cls !== 'land') : attUnits;
    const defFighters = defHasSea ? defUnits.filter(u => UNITS[u.code].cls !== 'land') : defUnits;

    const aList = flatten(attFighters);
    const dList = flatten(defFighters);
    const attLosses = {};
    const defLosses = {};
    const notes = [];

    // Binary-verified in winwar2.exe seg2:0x09c0..0x0a98 (DoShot):
    // - Non-SUB shooting at SUB (attacking OR defending): halved (integer div 2)
    // - Event P (WINTER.BMP) in origNation === 'RUS' zones: halved (integer div 2)
    // - Land unit shooting at Air unit (attacking OR defending): halved (integer div 2)
    // - Hit roll: Random(100) <= str (no 95 cap)
    function hitProb(shooterNatId, shooterCode, targetNatId, targetCode, isAttacker) {
      const uS = UNITS[shooterCode], uT = UNITS[targetCode];
      let val = isAttacker ? unitAtk(shooterNatId, shooterCode) : unitDef(shooterNatId, shooterCode);
      if (targetCode === 'SUB' && shooterCode !== 'SUB') val = Math.trunc(val / 2);
      if (state.activeEventId === 'P' && defTile.origNation === 'RUS') val = Math.trunc(val / 2);
      if (uS.cls === 'land' && uT.cls === 'air') val = Math.trunc(val / 2);
      if (isAttacker && opts.kamikaze && shooterCode === 'FTR') val *= 2;
      return Math.max(1, val);
    }

    function pickTarget(shooterCode, pool, isKamikaze) {
      if (!pool.length) return null;
      // Land units always target enemy Land units before Air units
      if (UNITS[shooterCode].cls === 'land') {
        const landPool = pool.filter(u => UNITS[u.code].cls === 'land');
        if (landPool.length) return landPool[Math.floor(Math.random() * landPool.length)];
      }
      // Kamikaze attacks prioritize Carriers and Battleships
      if (isKamikaze && shooterCode === 'FTR') {
        const capPool = pool.filter(u => u.code === 'CAR' || u.code === 'BTL');
        if (capPool.length) return capPool[Math.floor(Math.random() * capPool.length)];
      }
      return pool[Math.floor(Math.random() * pool.length)];
    }

    // 1. Submarine first strike (no counterattack!)
    let subKills = 0;
    aList.forEach(a => {
      if (a.code !== 'SUB') return;
      const tgs = dList.filter(d => !d.dead && !(opts.amphibious && UNITS[d.code].cls === 'sea'));
      const tgt = pickTarget('SUB', tgs, false);
      if (!tgt) return;
      if (Math.floor(Math.random() * 100) <= hitProb(a.nation, 'SUB', tgt.nation, tgt.code, true)) {
        tgt.dead = true;
        tgt.subKill = true;
        subKills++;
        defLosses[tgt.code] = (defLosses[tgt.code] || 0) + 1;
      }
    });
    if (subKills) notes.push(`Submarine first strike sank ${subKills} unit(s) without counterattack!`);

    // 2. Remaining attackers fire
    aList.forEach(a => {
      if (a.code === 'SUB') return;
      const tgs = dList.filter(d => !d.dead && !(opts.amphibious && UNITS[d.code].cls === 'sea'));
      const tgt = pickTarget(a.code, tgs, opts.kamikaze);
      if (!tgt) return;
      if (Math.floor(Math.random() * 100) <= hitProb(a.nation, a.code, tgt.nation, tgt.code, true)) {
        tgt.dead = true;
        defLosses[tgt.code] = (defLosses[tgt.code] || 0) + 1;
      }
      if (opts.kamikaze && a.code === 'FTR') {
        a.dead = true;
        attLosses[a.code] = (attLosses[a.code] || 0) + 1;
      }
    });

    // 3. Defenders counterattack (except units killed by subs)
    dList.forEach(d => {
      if (d.subKill) return;
      const tgs = aList.filter(a => !a.dead);
      const tgt = pickTarget(d.code, tgs, false);
      if (!tgt) return;
      if (Math.floor(Math.random() * 100) <= hitProb(d.nation, d.code, tgt.nation, tgt.code, false)) {
        tgt.dead = true;
        attLosses[tgt.code] = (attLosses[tgt.code] || 0) + 1;
      }
    });

    aList.forEach(a => { if (a.dead) a.ref.count--; });
    dList.forEach(d => { if (d.dead) d.ref.count--; });
    cleanupTile(defTile);

    const defLeft = defFighters.some(u => u.count > 0 && !(opts.amphibious && UNITS[u.code].cls === 'sea'));
    const attLeft = attFighters.some(u => u.count > 0);
    return { attNat, defNat: defUnits[0].nation, attLosses, defLosses, defDestroyed: !defLeft, attDestroyed: !attLeft, notes };
  }

  // Binary-verified in winwar2.exe seg2:0x1c08..0x1c1c:
  // Each air unit entering an enemy zone with AA guns rolls Random(100) <= aaGuns (~aaGuns% chance).
  function applyAA(natId, movingUnits, dstTile) {
    if (dstTile.kind !== 'land' || !dstTile.aaGuns || !isHostile(natId, dstTile.nation)) return 0;
    let shot = 0;
    movingUnits.forEach(u => {
      if (UNITS[u.code].cls !== 'air') return;
      let dead = 0;
      for (let i = 0; i < u.count; i++) if (Math.floor(Math.random() * 100) <= dstTile.aaGuns) dead++;
      u.count -= dead;
      shot += dead;
    });
    if (shot > 0) playSfx('aafire');
    return shot;
  }

  function conquerIfPossible(natId, dstTile, movingUnits) {
    if (dstTile.kind !== 'land') return;
    if (dstTile.nation === natId) return;
    if (!movingUnits.some(u => UNITS[u.code].cls === 'land' && u.count > 0)) return;
    if (enemyUnitsOf(dstTile, natId).length > 0) return;

    const prevOwner = dstTile.nation;
    // Allies can never take over a zone already owned by their own alliance (matches original v3.07)
    if (!state.freeForAll && sideOf(prevOwner) === sideOf(natId)) return;
    // Only hostile zones (or neutral zones when permitted) can be conquered
    if (!isHostile(natId, prevOwner) && !(sideOf(prevOwner) === 'neutral' && canAttackNeutral(natId))) return;

    // Liberate original ally zone if friendly!
    if (!state.freeForAll && sideOf(dstTile.origNation) === sideOf(natId) && dstTile.origNation !== 'NEU') {
      dstTile.nation = dstTile.origNation;
    } else {
      dstTile.nation = natId;
    }
    // Binary-verified in winwar2.exe seg2:0x229c..0x22aa: captured factories cannot produce same turn
    dstTile.unitsBuilt = dstTile.factories;
    playSfx('conquer');
    setMsg(`${state.nations[natId].name} conquered ${dstTile.name}!`);

    // Check Vichy France trigger!
    if (dstTile.code === 'FRA' && natId === 'GER' && !state.vichyFrance && prevOwner === 'FRA') {
      if (!state.seenEvents) state.seenEvents = {};
      if (!state.seenEvents['1']) {
        state.seenEvents['1'] = true;
        state.pendingEvent = { id: '1', prefix: '' };
      }
      if (state.nations.GER.human) {
        openModal('Establish Vichy France?', `<div class="note-box">France has fallen! Establish a <strong>Vichy Government</strong>?<br /><br />• Grants Germany <strong>50%</strong> of remaining French territories' income.<br />• Applies a <strong>−250 point</strong> penalty to Axis final score if Axis wins.</div>`, [
          { label: 'No', onClick: closeModal },
          { label: 'Establish Vichy', primary: true, onClick: () => { state.vichyFrance = true; setMsg('Vichy France established.'); closeModal(); renderAll(); } },
        ]);
      } else {
        state.vichyFrance = true;
      }
    }
  }

  function executeMove(srcCode, dstCode, opts = {}) {
    const src = tileByCode[srcCode];
    const dst = tileByCode[dstCode];
    if (!src || !dst) return;
    const natId = curNationId();
    const moving = unitsOf(src, natId, true);
    const chk = canMove(src, dst, moving, natId);
    if (!chk.ok) { showToast(chk.reason); return; }

    // Neutral attack check (verified in winwar2.exe seg1:0x02f9 & TFRMSPLASH.txt str[82])
    if (dst.kind === 'land' && sideOf(dst.nation) === 'neutral' && moving.some(u => UNITS[u.code].cls === 'land')) {
      if (!canAttackNeutral(natId)) {
        if (state.nations[natId].human) {
          showToast('Your Nation does not support attacks on neutral powers.', 3200);
          setMsg('Your Nation does not support attacks on neutral powers.');
        }
        return;
      }
      const neutralDef = neutralUnitsOf(dst, natId);
      const resolveNeutralAttack = () => {
        playSfx('blast');
        const movingArr = detachMoving(src, moving);
        const aaLost = applyAA(natId, movingArr, dst);
        const res = resolveBattle(natId, movingArr, dst, { neutralTarget: true });
        if (aaLost) res.notes.unshift(`AA fire shot down ${aaLost} air unit(s)!`);
        if (res.defDestroyed && !res.attDestroyed) {
          if (state.options.autoReserve && state.nations[natId].human) {
            dst.units.forEach(u => { if (u.nation === natId) u.active = false; });
          }
          movingArr.filter(u => u.count > 0).forEach(u => {
            u.move = Math.max(0, u.move - 1);
            mergeUnit(dst, u);
          });
          conquerIfPossible(natId, dst, movingArr);
          selectedCode = dst.code;
          res.notes.push(`Captured neutral ${dst.name}!`);
        } else {
          movingArr.filter(u => u.count > 0).forEach(u => {
            u.move = Math.max(0, u.move - 1);
            mergeUnit(src, u);
          });
          res.notes.push(res.attDestroyed ? 'Attacking force eliminated!' : 'Neutral defenders held the zone.');
        }
        cleanupTile(src); cleanupTile(dst);
        actionMode = null;
        if (!aiSilent) renderAll();
        if (state.nations[natId].human) showCombatModal(res, src.name, dst.name);
      };
      if (neutralDef.length > 0) {
        if (state.nations[natId].human) {
          showConfirm('Attack Neutral Territory?', `Attack <strong>${dst.name}</strong> (Neutral garrison)?`, resolveNeutralAttack);
        } else {
          resolveNeutralAttack();
        }
        return;
      }
    }

    // Binary-verified in winwar2.exe seg2:0x1eb0..0x1ef6 & seg2:0x1b31 (100.0f):
    // Movement RP cost = sum(unitCost * movingCount) / 100.0 (Real48 fractional RP).
    const unitTotal = moving.reduce((a, u) => a + u.count, 0);
    const mvCost = calcMoveCost(moving, natId);
    state.nations[natId].resources = Math.max(0, +(state.nations[natId].resources - mvCost).toFixed(4));

    const movingArr = detachMoving(src, moving);
    const carriedArr = [];
    // Keep embarked land units aboard departing Transports instead of stranding them in open sea!
    if (src.kind === 'sea' && dst.kind === 'sea') {
      const movingTrnCap = movingArr.reduce((a, u) => a + (u.code === 'TRN' ? u.count * 2 : 0), 0);
      const movingLandW = movingArr.reduce((a, u) => a + (u.code === 'INF' ? u.count : (u.code === 'ARM' ? u.count * 2 : 0)), 0);
      const dstFree = Math.max(0, transportCapacity(dst, natId) - landWeight(dst, natId) + movingTrnCap - movingLandW);
      let excess = landWeight(src, natId) - transportCapacity(src, natId);
      let takeW = Math.min(excess, dstFree);
      if (takeW > 0) {
        // Pull excess INF/ARM from src (prefer weight-1 INF to pack cleanly, or ARM weight 2)
        const pool = src.units
          .filter(u => u.nation === natId && (u.code === 'INF' || u.code === 'ARM') && u.count > 0)
          .sort((a, b) => (a.code === 'INF' ? -1 : 1) - (b.code === 'INF' ? -1 : 1));
        for (const u of pool) {
          if (takeW <= 0) break;
          const wt = u.code === 'ARM' ? 2 : 1;
          const maxTake = Math.min(u.count, Math.floor(takeW / wt));
          if (maxTake <= 0) continue;
          u.count -= maxTake;
          takeW -= maxTake * wt;
          carriedArr.push({ ...u, count: maxTake, carried: true, uid: Math.random().toString(36).slice(2, 9) });
        }
        cleanupTile(src);
      }
    }
    const isSailing = src.kind === 'sea' && dst.kind === 'sea';
    const aaLost = applyAA(natId, movingArr, dst);
    const enemies = enemyUnitsOf(dst, natId);
    const isAmp = src.kind === 'sea' && dst.kind === 'land' && enemies.length > 0;
    const shouldFight = enemies.length > 0 && (!chk.allAir || opts.airStrike || opts.kamikaze);

    if (shouldFight) {
      playSfx(opts.kamikaze ? 'explosio' : 'blast');
      let res = null;
      if (isAmp) {
        // Amphibious assault continues until one side eliminated!
        let rounds = 0;
        let totA = {}, totD = {};
        while (rounds < 20) {
          rounds++;
          res = resolveBattle(natId, movingArr, dst, { amphibious: true });
          if (!res) break;
          Object.entries(res.attLosses).forEach(([k, v]) => totA[k] = (totA[k] || 0) + v);
          Object.entries(res.defLosses).forEach(([k, v]) => totD[k] = (totD[k] || 0) + v);
          if (res.defDestroyed || res.attDestroyed) break;
        }
        if (res) {
          res.attLosses = totA; res.defLosses = totD;
          res.notes.push(`Amphibious assault lasted ${rounds} round(s).`);
        }
      } else {
        res = resolveBattle(natId, movingArr, dst, { kamikaze: opts.kamikaze });
      }
      if (aaLost) res.notes.unshift(`AA fire shot down ${aaLost} air unit(s)!`);

      // If attacking Transports sank during a sea battle, lose their excess embarked land units right away
      // (prevents embarked INF/ARM from teleporting back onto spare Transports remaining at src).
      let attSunkLand = 0;
      if (isSailing && (res.attLosses.TRN || 0) > 0) {
        const remCap = movingArr.reduce((a, u) => a + (u.code === 'TRN' ? u.count * 2 : 0), 0);
        const embPool = [...movingArr, ...carriedArr].filter(u => UNITS[u.code].cls === 'land' && u.count > 0);
        const embW = embPool.reduce((a, u) => a + u.count * (u.code === 'ARM' ? 2 : 1), 0);
        let excess = embW - remCap;
        if (excess > 0) {
          embPool.sort((a, b) => (a.code === 'ARM' ? -1 : 1) - (b.code === 'ARM' ? -1 : 1));
          for (const u of embPool) {
            if (excess <= 0) break;
            const wt = u.code === 'ARM' ? 2 : 1;
            const drop = Math.min(u.count, Math.ceil(excess / wt));
            u.count -= drop;
            excess -= drop * wt;
            attSunkLand += drop;
          }
        }
      }

      if (res.defDestroyed && !res.attDestroyed) {
        if (state.options.autoReserve && state.nations[natId].human) {
          dst.units.forEach(u => { if (u.nation === natId) u.active = false; });
        }
        movingArr.filter(u => u.count > 0).forEach(u => {
          if (!(isSailing && UNITS[u.code].cls === 'land')) u.move = Math.max(0, u.move - 1);
          mergeUnit(dst, u);
        });
        carriedArr.filter(u => u.count > 0).forEach(u => { delete u.carried; mergeUnit(dst, u); });
        conquerIfPossible(natId, dst, movingArr);
        selectedCode = dst.code;
        res.notes.push('Zone cleared — active units advanced!');
      } else {
        movingArr.filter(u => u.count > 0).forEach(u => {
          if (!(isSailing && UNITS[u.code].cls === 'land')) u.move = Math.max(0, u.move - 1);
          mergeUnit(src, u);
        });
        carriedArr.filter(u => u.count > 0).forEach(u => { delete u.carried; mergeUnit(src, u); });
        res.notes.push(res.attDestroyed ? 'Attacking force eliminated!' : 'Defenders held the zone.');
      }
      cleanupTile(src); cleanupTile(dst);
      const sunkDst = sinkExcessEmbarked(dst);
      const sunkSrc = sinkExcessEmbarked(src);
      const sunkTot = attSunkLand + sunkDst + sunkSrc;
      if (sunkTot > 0) {
        res.notes.push(`${sunkTot} embarked land unit(s) lost with sunk Transport(s)!`);
      }
      actionMode = null;
      if (!aiSilent) renderAll();
      if (state.nations[natId].human) showCombatModal(res, src.name, dst.name);
      return;
    }

    // Peaceful move (or air flyover)
    // Verified in winwar2.exe (imAuto = Place Units in Destination Zone into Reserve when Moving)
    if (state.options.autoReserve && state.nations[natId].human) {
      dst.units.forEach(u => { if (u.nation === natId) u.active = false; });
    }
    movingArr.filter(u => u.count > 0).forEach(u => {
      if (!(isSailing && UNITS[u.code].cls === 'land')) u.move = Math.max(0, u.move - 1);
      mergeUnit(dst, u);
    });
    const carriedCount = carriedArr.reduce((a, u) => a + u.count, 0);
    carriedArr.filter(u => u.count > 0).forEach(u => { delete u.carried; mergeUnit(dst, u); });
    conquerIfPossible(natId, dst, movingArr);
    cleanupTile(src); cleanupTile(dst);
    selectedCode = dst.code;
    actionMode = null;
    playSfx('goodmov');
    setMsg(`Moved ${unitTotal} unit(s) to ${dst.name}.` + (carriedCount ? ` (carried ${carriedCount} embarked)` : '') + (aaLost ? ` (AA shot down ${aaLost} air!)` : ''));
    if (!aiSilent) renderAll();
  }

  function detachMoving(src, list) {
    const out = list.map(u => ({ ...u, uid: Math.random().toString(36).slice(2, 9) }));
    const uids = new Set(list.map(u => u.uid));
    src.units = src.units.filter(u => !uids.has(u.uid));
    return out;
  }

  // --- Special Actions ---
  // Verified in winwar2.exe seg6:0x3586 (pbAirStrikeClick): strikes enemy units in the CURRENT zone immediately!
  function executeAirStrikeInPlace(tile, opts = {}) {
    const nid = curNationId();
    const act = unitsOf(tile, nid, true).filter(u => UNITS[u.code].cls === 'air' && (!opts.kamikaze || u.code === 'FTR'));
    if (!act.length) { showToast('No active air units selected in this zone.'); return; }
    if (enemyUnitsOf(tile, nid).length === 0) { showToast('No enemy units in this zone to strike.'); return; }
    if (minMove(act) < 1) { showToast('Not enough movement points for Air Strike.'); return; }

    const movingArr = detachMoving(tile, act);
    playSfx(opts.kamikaze ? 'explosio' : 'blast');
    const res = resolveBattle(nid, movingArr, tile, { kamikaze: !!opts.kamikaze });
    movingArr.filter(u => u.count > 0).forEach(u => {
      u.move = Math.max(0, u.move - 1);
      mergeUnit(tile, u);
    });
    cleanupTile(tile);
    const sunk = sinkExcessEmbarked(tile);
    if (sunk > 0) res.notes.push(`${sunk} embarked land unit(s) lost with sunk Transport(s)!`);
    actionMode = null;
    setMsg(`${opts.kamikaze ? 'Kamikaze' : 'Air Strike'} in ${tile.name} complete.`);
    renderAll();
    if (state.nations[nid].human) showCombatModal(res, tile.name, tile.name);
  }

  // Binary-verified in winwar2.exe seg2:0x3665..0x3770:
  // Each BTL rolls Random(100) <= 10 against every enemy INF and ARM unit in the target zone.
  function rollShoreBombard(totalBtl, enemyLand) {
    let killed = 0;
    for (let b = 0; b < totalBtl; b++) {
      enemyLand.forEach(u => {
        if (u.count <= 0) return;
        const n = u.count;
        for (let i = 0; i < n; i++) {
          if (Math.floor(Math.random() * 100) <= 10) {
            u.count--;
            killed++;
          }
        }
      });
    }
    return killed;
  }

  // Binary-verified in winwar2.exe seg2:0x328c..0x33c0:
  // Per bomber: dmg += Random(3); fac if Random(100) < factories; aa if Random(50) < aaGuns; strip if Random(50) < airStrips.
  // Event K (B17.BMP, seg6:0x333b & seg2:0x337b): doubles Allied bombing dmg only.
  function rollStrategicBomb(tile, nB, attNatId = null) {
    let dmg = 0, facLost = 0, aaLost = 0, stripLost = 0;
    for (let i = 0; i < nB; i++) {
      dmg += Math.floor(Math.random() * 3);
      if (Math.floor(Math.random() * 100) < tile.factories) facLost++;
      if (Math.floor(Math.random() * 50) < tile.aaGuns) aaLost++;
      if (Math.floor(Math.random() * 50) < tile.airStrips) stripLost++;
    }
    const isAlliedB17 = state.activeEventId === 'K' && attNatId && sideOf(attNatId) === 'allies';
    if (isAlliedB17) dmg *= 2;
    facLost = Math.min(tile.factories, facLost);
    aaLost = Math.min(tile.aaGuns, aaLost);
    stripLost = Math.min(tile.airStrips, stripLost);
    tile.bombDamage = +(tile.bombDamage + dmg).toFixed(1);
    if (tile.code === 'ENG' && dmg > 0) state.englandBombedThisRound = (state.englandBombedThisRound || 0) + dmg;
    tile.factories -= facLost;
    tile.aaGuns -= aaLost;
    tile.airStrips -= stripLost;
    const extra = [];
    for (let i = 0; i < facLost; i++) extra.push('Factory');
    for (let i = 0; i < aaLost; i++) extra.push('AA');
    for (let i = 0; i < stripLost; i++) extra.push('AirStrip');
    return { dmg, facLost, aaLost, stripLost, extra };
  }

  function doShoreBombard(src, dst) {
    if (!src || src.kind !== 'sea') {
      showToast('Select a sea zone containing your Battleships first.');
      actionMode = null; renderAll(); return;
    }
    if (!dst || dst.kind !== 'land' || !src.adjacent.includes(dst.code)) {
      showToast('Click an adjacent gold-highlighted enemy land zone to bombard (bombard cancelled).');
      actionMode = null;
      if (dst) selectedCode = dst.code;
      renderAll(); return;
    }
    const natId = curNationId();
    // Binary-verified in winwar2.exe seg6:0x1855: Shore Bombard fires active Battleships only.
    const btls = src.units.filter(u => u.nation === natId && u.code === 'BTL' && u.active && !u.bombed && u.count > 0);
    if (!btls.length) { showToast('No active ready Battleships in this sea zone.'); actionMode = null; renderAll(); return; }
    const enemyLand = dst.units.filter(u => isHostile(natId, u.nation) && UNITS[u.code].cls === 'land' && u.count > 0);
    if (!enemyLand.length) { showToast(`${dst.name} has no enemy land units to bombard.`); actionMode = null; renderAll(); return; }

    btls.forEach(u => u.bombed = true);
    const totalBtl = btls.reduce((a, u) => a + u.count, 0);
    const killed = rollShoreBombard(totalBtl, enemyLand);
    cleanupTile(dst);
    playSfx('bombard');
    setMsg(`Shore Bombardment on ${dst.name}: ${killed} enemy land unit(s) eliminated!`);
    showToast(`Shore Bombardment eliminated ${killed} unit(s)!`, 2800);
    actionMode = null;
    renderAll();
  }

  function doStrategicBomb() {
    const t = tileByCode[selectedCode];
    const natId = curNationId();
    if (!t || t.kind !== 'land' || !isHostile(natId, t.nation)) {
      showToast('Move Bombers over an enemy land zone first.'); return;
    }
    const bmbs = t.units.filter(u => u.nation === natId && u.code === 'BOM' && !u.bombed && u.count > 0);
    const nB = bmbs.reduce((a, u) => a + u.count, 0);
    if (!nB) { showToast('No ready Bombers in this zone.'); return; }
    bmbs.forEach(u => u.bombed = true);
    const { dmg, extra } = rollStrategicBomb(t, nB, natId);
    playSfx('bomb');
    const msg = `Bombed ${t.name}: ${dmg} RP damage` + (extra.length ? `, destroyed: ${extra.join(', ')}` : '') + '!';
    setMsg(msg); showToast(msg, 3200);
    renderAll();
  }

  // Binary-verified in winwar2.exe seg6:0x3c4a..0x3d55 & seg6:0x25d8:
  // Costs 2 RP; atomicStep resets to 1 each turn and increments per click in same turn,
  // adding 1 / atomicStep to atomicProgress (rewards steady 2 RP/turn research).
  function doAtomicResearch() {
    const n = curNation();
    if (n.hasAtomBomb) { showToast('Your nation already possesses Atomic Bomb capability!'); return; }
    if (n.resources < 2) { showToast('Need 2 RP for Atomic Research.'); return; }
    n.resources -= 2;
    n.atomicSpentThisTurn++;
    const gain = 1.0 / n.atomicSpentThisTurn;
    n.atomicProgress = +(n.atomicProgress + gain).toFixed(4);
    playSfx('goodmov');
    setMsg(`Atomic Research: ${Math.min(100, Math.round(n.atomicProgress * 10))}% progress (breakthrough checked at turn start).`);
    renderBar();
  }

  // Binary-verified in winwar2.exe seg3:0x1150..0x1215:
  // Unlocks inside frmNewTurn when atomicProgress > 10 and Random(100) < atomicProgress * 10.
  function checkAtomicUnlock(nid) {
    const n = state.nations[nid];
    if (!n || n.hasAtomBomb) return;
    if (n.atomicProgress > 10 && Math.floor(Math.random() * 100) < Math.round(n.atomicProgress * 10)) {
      n.hasAtomBomb = true;
      state.pendingEvent = { id: 'C', prefix: n.name };
    }
  }

  // Binary-verified in winwar2.exe seg6:0x3b42..0x3bcc:
  // Reduces target tile.value by Random(3) + 2 (2..4, clamped to tile.value); origValue preserved for scoring.
  function applyAtomicBombDamage(tile) {
    const red = Math.min(tile.value, Math.floor(Math.random() * 3) + 2);
    tile.value -= red;
    return red;
  }

  function doAtomicBomb() {
    const n = curNation();
    const t = tileByCode[selectedCode];
    if (!n.hasAtomBomb) { showToast('Complete Atomic Research first.'); return; }
    if (!t || t.kind !== 'land' || !isHostile(n.id, t.nation)) {
      showToast('Select an enemy land zone containing your Bomber.'); return;
    }
    const bmbs = t.units.filter(u => u.nation === n.id && u.code === 'BOM' && !u.bombed && u.count > 0);
    if (!bmbs.length) { showToast('Need a ready Bomber in this enemy zone.'); return; }
    showConfirm('Drop Atomic Bomb?', `Permanently reduce <strong>${t.name}</strong>'s value by 2–4 points with an Atomic Bomb?`, () => {
      bmbs[0].bombed = true;
      const red = applyAtomicBombDamage(t);
      playSfx('explosio');
      showToast(`Atomic Bomb hit ${t.name}! Value permanently reduced by ${red}.`, 4500);
      setMsg(`Atomic Bomb struck ${t.name} (value now ${t.value}).`);
      renderAll();
    });
  }

  // Verified in winwar2.exe 0x3be20..0x3bec9 & TFRMBUILD.txt:
  // - 1 Air Strip holds 1 air unit (FTR or BOM), shared across the same alliance (or own nation in FFA).
  // - 1 Carrier holds up to 4 FTRs of the same nation only (never BOM).
  function findUnbasedAir(natId) {
    const bad = [];
    state.tiles.forEach(t => {
      const ftrs = t.units.filter(u => u.nation === natId && u.code === 'FTR').reduce((a, u) => a + u.count, 0);
      const bmbs = t.units.filter(u => u.nation === natId && u.code === 'BOM').reduce((a, u) => a + u.count, 0);
      if (ftrs + bmbs === 0) return;

      const friendlyTile = t.kind === 'land' && sideOf(t.nation) !== 'neutral' &&
        (state.freeForAll ? t.nation === natId : sideOf(t.nation) === sideOf(natId));
      let stripCap = 0;
      if (friendlyTile && t.airStrips > 0) {
        const alliesAir = t.units.reduce((a, u) => {
          if (u.count <= 0 || u.nation === natId || UNITS[u.code].cls !== 'air') return a;
          const sameSide = state.freeForAll ? false : sideOf(u.nation) === sideOf(natId);
          return sameSide ? a + u.count : a;
        }, 0);
        stripCap = Math.max(0, t.airStrips - alliesAir);
      }
      const carCap = t.units.filter(u => u.nation === natId && u.code === 'CAR').reduce((a, u) => a + u.count * 4, 0);

      // Bombers can only use Air Strips; Fighters can use remaining Air Strips or own Carriers
      const unbasedBmbs = Math.max(0, bmbs - stripCap);
      const remStrips = Math.max(0, stripCap - bmbs);
      const unbasedFtrs = Math.max(0, ftrs - remStrips - carCap);
      if (unbasedBmbs > 0 || unbasedFtrs > 0) {
        bad.push({ tile: t, ftrs: unbasedFtrs, bmbs: unbasedBmbs });
      }
    });
    return bad;
  }

  // --- Turn Flow & AI ---
  function endTurn() {
    if (aiBusy || state.winner) return;
    const nid = curNationId();
    const unbased = findUnbasedAir(nid);
    if (unbased.length > 0 && curNation().human) {
      showConfirm('Unbased Aircraft Warning', `You have unbased aircraft in <strong>${unbased.map(x => x.tile.name).join(', ')}</strong>. They will crash if you end your turn. Proceed?`, () => {
        destroyUnbasedAir(nid);
        advanceTurn();
      });
      return;
    }
    destroyUnbasedAir(nid);
    advanceTurn();
  }

  function destroyUnbasedAir(nid) {
    findUnbasedAir(nid).forEach(({ tile, bmbs, ftrs }) => {
      let fb = bmbs, ff = ftrs;
      tile.units.forEach(u => {
        if (u.nation !== nid) return;
        if (u.code === 'BOM' && fb > 0) { const k = Math.min(u.count, fb); u.count -= k; fb -= k; }
        if (u.code === 'FTR' && ff > 0) { const k = Math.min(u.count, ff); u.count -= k; ff -= k; }
      });
      cleanupTile(tile);
    });
  }

  function checkVictory() {
    if (state.freeForAll || state.winner) return;
    const ax = axisScore();
    if (ax >= 120) {
      state.winner = 'axis';
      playSfx('conquer');
      const finalScore = Math.max(0, Math.round(ax * (state.alliedProdMult / state.axisProdMult) * 10 - state.turn * 25 - (state.vichyFrance ? 250 : 0)));
      openModal('AXIS VICTORY!', `<div style="text-align:center;padding:8px;"><h2 style="color:#800000;margin:0 0 8px;">Axis Reached ${ax} Points!</h2><p>Final Score: <strong>${finalScore}</strong> (Turn ${state.turn})</p></div>`, [
        { label: 'Continue (Free For All)', onClick: () => { state.winner = null; state.freeForAll = true; closeModal(); renderAll(); } },
        { label: 'New Game', primary: true, onClick: () => { closeModal(); showNewGameModal(); } },
      ]);
    } else if (ax <= 40) {
      state.winner = 'allies';
      playSfx('conquer');
      const al = alliesScore();
      const finalScore = Math.max(0, Math.round(al * (state.axisProdMult / state.alliedProdMult) * 10 - state.turn * 25));
      openModal('ALLIED VICTORY!', `<div style="text-align:center;padding:8px;"><h2 style="color:#000080;margin:0 0 8px;">Axis Reduced to ${ax} Points!</h2><p>Final Score: <strong>${finalScore}</strong> (Turn ${state.turn})</p></div>`, [
        { label: 'Continue (Free For All)', onClick: () => { state.winner = null; state.freeForAll = true; closeModal(); renderAll(); } },
        { label: 'New Game', primary: true, onClick: () => { closeModal(); showNewGameModal(); } },
      ]);
    }
  }

  const EVENTS = window.WW3_EVENTS || {};
  const SEASONS = ['Spring', 'Summer', 'Fall', 'Winter'];
  function turnLabel(turn) {
    const s = SEASONS[(Math.max(1, turn) - 1) % 4];
    const y = 1939 + Math.floor((Math.max(1, turn) - 1) / 4);
    return `Turn ${turn}, ${s} ${y}`;
  }

  function applyV2Rockets() {
    // Binary-verified in winwar2.exe seg6:0x2564..0x25aa & seg6:0x2453..0x2495:
    // After Germany's turn, if Event F (V2.BMP) has fired, ENG and FRA take Random(6)+1 bombing damage.
    if (!state.v2Rockets) return;
    const fra = tileByCode.FRA, eng = tileByCode.ENG;
    if (fra && fra.nation === 'FRA') {
      fra.bombDamage = +(fra.bombDamage + Math.floor(Math.random() * 6) + 1).toFixed(1);
    }
    if (eng && eng.nation === 'UK') {
      eng.bombDamage = +(eng.bombDamage + Math.floor(Math.random() * 6) + 1).toFixed(1);
    }
  }

  function maybeQueueTurnEvent() {
    if (!state.seenEvents) state.seenEvents = {};
    if (!state.pendingEvent) state.pendingEvent = null;
    const year = 1939 + Math.floor((Math.max(1, state.turn) - 1) / 4);
    const isWinter = ((Math.max(1, state.turn) - 1) % 4) === 3;
    if (state.turn === 1 && !state.seenEvents['8']) {
      state.seenEvents['8'] = true;
      state.pendingEvent = { id: '8', prefix: '' };
      return;
    }
    // Binary-verified in winwar2.exe seg3:0x10d7: Winter (Event P) activates EVERY Winter turn!
    if (isWinter) {
      state.activeEventId = 'P';
      if (!state.seenEvents['P']) {
        state.seenEvents['P'] = true;
        state.pendingEvent = { id: 'P', prefix: '' };
        return;
      }
    }
    if (state.turn === 2 && !state.seenEvents['2'] && tileByCode.GREE) {
      state.seenEvents['2'] = true;
      tileByCode.GREE.nation = 'USA';
      state.pendingEvent = { id: '2', prefix: '' };
      return;
    }
    if (state.turn === 3 && !state.seenEvents['3'] && tileByCode.ICE) {
      state.seenEvents['3'] = true;
      tileByCode.ICE.nation = 'UK';
      state.pendingEvent = { id: '3', prefix: '' };
      return;
    }
    if (state.turn >= 4 && !state.seenEvents['7']) {
      state.seenEvents['7'] = true;
      state.pendingEvent = { id: '7', prefix: '' };
      return;
    }
    if (isWinter) return;
    // Binary-verified deterministic triggers (seg3:0x0f90..0x1105)
    if (!state.seenEvents['9'] && (state.englandBombedThisRound || 0) > 0) {
      state.seenEvents['9'] = true;
      state.activeEventId = '9';
      state.pendingEvent = { id: '9', prefix: '' };
      return;
    }
    if (!state.seenEvents['A'] && state.nations.RUS.attackedByAxis) {
      state.seenEvents['A'] = true;
      state.activeEventId = 'A';
      state.pendingEvent = { id: 'A', prefix: '' };
      return;
    }
    // Pool of historical flavor/bonus events gated by original exe years
    const pool = ['J', 'L', 'M', 'O', 'G', 'K', 'N', 'B'].filter(k => !state.seenEvents[k]);
    if (year > 1939 && !state.seenEvents['E']) pool.push('E');
    if (year > 1941 && !state.seenEvents['D']) pool.push('D');
    if (year > 1942 && !state.seenEvents['Q']) pool.push('Q');
    if (year > 1943 && !state.seenEvents['F']) pool.push('F');
    if (pool.length && Math.random() < 0.6) {
      const pick = pool[Math.floor(Math.random() * pool.length)];
      state.seenEvents[pick] = true;
      // Apply authentic effects from winwar2.exe seg1/seg3/seg6
      if (pick === 'J') state.nations.IT.resources += 25;
      else if (pick === 'L') state.nations.GER.resources += 30;
      else if (pick === 'M') state.nations.FRA.resources += 30;
      else if (pick === 'O') state.nations.RUS.resources += 40;
      else if (pick === 'D') state.gerFtrBonus = true;
      else if (pick === 'E') state.gerBomBonus = true;
      else if (pick === 'F') state.v2Rockets = true;
      else if (pick === 'Q') state.usaCodeBonus = true;
      else if (pick === 'B') state.ussrNoNeutrals = true;
      state.activeEventId = pick;
      state.pendingEvent = { id: pick, prefix: '' };
    }
  }

  function showNewTurnEventModal(evObj, afterClose = null) {
    const id = evObj?.id || state.lastEvent?.id || '8';
    const ev = EVENTS[id];
    if (!ev) { if (afterClose) afterClose(); return; }
    state.lastEvent = { id, prefix: evObj?.prefix || '', turn: state.turn };
    playSfx('drum');
    let showDetail = false;
    const el = document.createElement('div');
    el.className = 'nt-wrap';
    const imgFile = ev.bmp
      ? `assets/events/${ev.bmp.replace(/\.bmp$/i, '.jpg').toLowerCase()}`
      : 'assets/newturn_default.png';
    const redraw = () => {
      const headline = (evObj?.prefix || '') + ev.text;
      el.innerHTML = `
        <div class="nt-banner">${turnLabel(state.turn)}</div>
        <div class="nt-frame" id="nt-frame" title="Click to toggle historical details">
          ${showDetail && ev.detail
            ? `<div class="nt-detail-box">${ev.detail.replace(/\n/g, '<br /><br />')}</div>`
            : `<img src="${imgFile}" alt="${ev.bmp || 'Historical Event'}" onerror="this.onerror=null;this.src='assets/newturn_default.png';" />`
          }
        </div>
        <div class="nt-memo">${headline}</div>
        <div class="nt-foot">
          <span>${showDetail ? 'Click box above to return to photo' : 'Click photo to read full historical background'}</span>
          <button class="win-btn primary" id="nt-close" style="min-width:110px;">Close</button>
        </div>
      `;
      el.querySelector('#nt-frame').onclick = () => { showDetail = !showDetail; redraw(); };
      el.querySelector('#nt-close').onclick = () => { closeModal(); };
    };
    redraw();
    openModal('New Turn Events', el, [], { flush: true, onClose: afterClose });
  }

  const NATION_ADJ = {
    USA: 'US', UK: 'British', FRA: 'French', RUS: 'Soviet',
    GER: 'German', JAP: 'Japanese', IT: 'Italian',
  };
  let aiLog = [];

  function nearLandName(tile) {
    if (tile.kind === 'land') return tile.name;
    const adjLand = tile.adjacent.map(c => tileByCode[c]).find(t => t && t.kind === 'land');
    return adjLand ? adjLand.name : tile.code;
  }

  function snapshotScores() {
    const byNation = {};
    TURN_ORDER.forEach(id => {
      byNation[id] = state.tiles.reduce((s, t) => s + (t.kind === 'land' && t.nation === id ? scoreVal(t) : 0), 0);
    });
    return { turn: state.turn, allies: alliesScore(), axis: axisScore(), byNation };
  }

  function showComputerLogModal(nid, lines, afterClose) {
    if (state.options.autoCloseAI) { afterClose(); return; }
    const n = state.nations[nid];
    const el = document.createElement('div');
    el.className = 'ai-wrap';
    const text = lines.length ? lines.join('\n') : `${NATION_ADJ[nid] || n.name} forces hold their positions.`;
    const wr = state.lastAiWinRate?.[nid];
    const wrBadge = (typeof wr === 'number')
      ? `<span style="margin-left:auto;font-size:10px;background:#000080;color:#ffff80;padding:1px 6px;border:1px solid #fff;">Est. ${n.side === 'axis' ? 'Axis' : 'Allied'} Win: ${Math.round(wr * 100)}%</span>`
      : '';
    el.innerHTML = `
      <div class="ai-head">
        <img src="${n.flag}" alt="${n.name}" />
        <span>${n.name} Computer Player has Completed its Turn</span>
        ${wrBadge}
      </div>
      <div class="ai-memo">${text}</div>
      <div class="ai-foot">
        <label style="display:flex;align-items:center;gap:4px;cursor:pointer;font-weight:bold;">
          <input type="checkbox" id="ai-autoclose" ${state.options.autoCloseAI ? 'checked' : ''} /> Auto-Close
        </label>
        <button class="win-btn primary" id="ai-close" style="min-width:105px;">Close</button>
      </div>
    `;
    el.querySelector('#ai-autoclose').onchange = (e) => {
      state.options.autoCloseAI = e.target.checked;
    };
    el.querySelector('#ai-close').onclick = () => { closeModal(); };
    openModal('Computer Turn Summary', el, [], { flush: true, onClose: afterClose });
  }

  function advanceTurn() {
    const endingNid = curNationId();
    // V-2 rockets strike England & France at the end of Germany's turn (seg6:0x2564)
    if (endingNid === 'GER') applyV2Rockets();
    state.turnIdx = (state.turnIdx + 1) % TURN_ORDER.length;
    if (state.turnIdx === 0) {
      state.activeEventId = null;
      state.englandBombedThisRound = 0;
      state.scores.push(snapshotScores());
      checkVictory();
      if (state.winner) { renderAll(); return; }
      state.turn++;
      maybeQueueTurnEvent();
    }
    const nid = curNationId();
    runProduction(nid);
    checkAtomicUnlock(nid);
    const n = curNation();
    actionMode = null;

    if (n.human) {
      aiBusy = false;
      hideToast();
      if (state.options.autoScroll) centerOnCapital(nid);
      renderAll();
      if (state.pendingEvent) {
        const ev = state.pendingEvent;
        state.pendingEvent = null;
        showNewTurnEventModal(ev, () => showProductionModal(nid));
      } else {
        showProductionModal(nid);
      }
    } else {
      aiBusy = true;
      renderAll();
      showToast(`${n.name} Computer Player is Acting ...`, 900);
      setTimeout(() => {
        const logs = runAI(nid);
        const crashed = findUnbasedAir(nid);
        if (crashed.length > 0) {
          destroyUnbasedAir(nid);
          const nLost = crashed.reduce((a, x) => a + x.ftrs + x.bmbs, 0);
          logs.push(`${NATION_ADJ[nid] || n.name} lost ${nLost} unbased air unit(s)!`);
        }
        aiBusy = false;
        renderAll();
        if (logs.length > 0 && !state.options.autoCloseAI && Object.values(state.nations).some(x => x.human)) {
          showComputerLogModal(nid, logs, advanceTurn);
        } else {
          advanceTurn();
        }
      }, 180);
    }
  }

  // --- Strategic AI: pure search-depth differentiation (1 / 5 / 10 / 15-ply) ---
  // ALL levels share the EXACT same economy, unit costs, combat rules, visibility (Stealth Subs),
  // neutral thresholds, garrison logic, and special capabilities. ZERO handicaps or disabled features!
  const AI_BASE_POLICY = {
    landAtkRatio: 1.00, navalRatio: 0.95, airRatio: 1.05,
    buildInfra: true, maxFactories: 2,
    useBomb: true, useBombard: true, useTransports: true,
    useSubBlockade: true, useAtomic: true, useGrant: true,
    useKamikaze: true, useRearMarch: true,
    neutralMinVal: 3, extraNoise: 0, garrisonScale: 1.0,
    lookahead: 1,
  };
  const AI_PROFILES = {
    easy:   { ...AI_BASE_POLICY, label: 'Easy',   searchPlies: 1,  mcTrials: 4,  beamWidth: 1, useCoord: false },
    normal: { ...AI_BASE_POLICY, label: 'Normal', searchPlies: 5,  mcTrials: 10, beamWidth: 3, useCoord: true  },
    hard:   { ...AI_BASE_POLICY, label: 'Hard',   searchPlies: 10, mcTrials: 16, beamWidth: 5, useCoord: true  },
    master: { ...AI_BASE_POLICY, label: 'Master', searchPlies: 15, mcTrials: 24, beamWidth: 7, useCoord: true  },
  };

  function aiCfg() {
    return AI_PROFILES[state?.aiLevel] || AI_PROFILES.normal;
  }

  // --- Win-Rate Evaluator & Monte Carlo Decision-Tree Engine ---
  // Strictly obeys Stealth Submarines (never peeks at hidden enemy SUBs).
  function aiUnitValueRP(u) {
    return unitCost(u.nation, u.code) * u.count;
  }

  function aiEvalWinRate(viewerNid, perspectiveSide) {
    const ax = axisScore();
    if (ax >= 120) return perspectiveSide === 'axis' ? 0.999 : 0.001;
    if (ax <= 40) return perspectiveSide === 'allies' ? 0.999 : 0.001;

    let sAxis = (ax - 80) * 3.8;
    let sAllies = (80 - ax) * 3.8;
    const isMySide = sd => sd === 'axis' || sd === 'allies';

    // Atomic readiness & progress
    TURN_ORDER.forEach(id => {
      const n = state.nations[id];
      const bonus = (n.hasAtomBomb ? 18 : 0) + Math.min(10, n.atomicProgress) * 1.1 + Math.min(40, n.resources) * 0.12;
      if (n.side === 'axis') sAxis += bonus;
      else if (n.side === 'allies') sAllies += bonus;
    });

    // Ongoing event & V-2 rocket awareness in win-rate eval
    if (state.v2Rockets) {
      if (tileByCode.ENG?.nation === 'UK') sAllies -= 3.5;
      if (tileByCode.FRA?.nation === 'FRA') sAllies -= 3.5;
    }
    state.tiles.forEach(t => {
      if (t.kind === 'land') {
        const sd = sideOf(t.nation);
        if (isMySide(sd)) {
          const n = state.nations[t.nation];
          const nMult = (state.activeEventId === 'N' && t.nation === 'FRA') ? 2.0 : 1.0;
          const effVal = Math.max(0, t.value * nMult - (t.bombDamage || 0) * 0.4) * (n ? n.commit : 1);
          let val = effVal * 2.1 + t.factories * 2.2 + t.airStrips * 0.65 + t.aaGuns * 0.35;
          if (sd === 'axis') sAxis += val;
          else sAllies += val;
        }
      }
      t.units.forEach(u => {
        if (u.count <= 0 || !isUnitVisibleTo(u, viewerNid)) return;
        const sd = sideOf(u.nation);
        if (!isMySide(sd)) return;
        const n = state.nations[u.nation];
        // Weight uncommitted US/USSR reserves slightly lower early game
        const readyMult = n ? (0.65 + 0.35 * n.commit) : 1.0;
        let v = aiUnitValueRP(u) * readyMult;
        if (u.code === 'FTR' || u.code === 'BOM') {
          v *= (t.kind === 'land' && t.airStrips > 0 && sideOf(t.nation) === sd) ? 1.05 : 0.90;
        }
        if (sd === 'axis') sAxis += v;
        else sAllies += v;
      });
    });

    const diff = perspectiveSide === 'axis' ? (sAxis - sAllies) : (sAllies - sAxis);
    return 1 / (1 + Math.exp(-diff / 220));
  }

  // Exact v3.07 Monte Carlo battle simulator (zero DOM/state mutation, respects Stealth Subs & Winter!)
  function aiSimBattleEV(attNat, attGroups, defGroups, dstTile, opts = {}, trials = 12) {
    const attHasSea = attGroups.some(u => u.count > 0 && UNITS[u.code].cls === 'sea');
    const defHasSea = !opts.amphibious && defGroups.some(u => u.count > 0 && UNITS[u.code].cls === 'sea');
    const attFight = attHasSea ? attGroups.filter(u => UNITS[u.code].cls !== 'land' && u.count > 0) : attGroups.filter(u => u.count > 0);
    const defFight = defHasSea ? defGroups.filter(u => UNITS[u.code].cls !== 'land' && u.count > 0) : defGroups.filter(u => u.count > 0);
    if (!attFight.length) return { winProb: 0, attLossRP: 0, defLossRP: 0, evRP: 0, survAtt: [] };
    if (!defFight.length) return { winProb: 1, attLossRP: 0, defLossRP: 0, evRP: 0, survAtt: attGroups.map(u => ({ ...u })) };

    const winterHalve = state.activeEventId === 'P' && dstTile?.origNation === 'RUS';
    const aaGuns = (dstTile?.kind === 'land' && dstTile.aaGuns && isHostile(attNat, dstTile.nation)) ? dstTile.aaGuns : 0;
    const hitP = (aNat, aCode, dNat, dCode, isAtk) => {
      const uA = UNITS[aCode], uD = UNITS[dCode];
      let val = isAtk ? unitAtk(aNat, aCode) : unitDef(dNat, dCode);
      if (dCode === 'SUB' && aCode !== 'SUB') val = Math.trunc(val / 2);
      if (winterHalve) val = Math.trunc(val / 2);
      if (uA.cls === 'land' && uD.cls === 'air') val = Math.trunc(val / 2);
      if (isAtk && opts.kamikaze && aCode === 'FTR') val *= 2;
      return Math.max(1, val);
    };
    const pickTgt = (sCode, pool, kami) => {
      if (!pool.length) return null;
      if (UNITS[sCode].cls === 'land') {
        const lp = pool.filter(u => UNITS[u.code].cls === 'land');
        if (lp.length) return lp[Math.floor(Math.random() * lp.length)];
      }
      if (kami && sCode === 'FTR') {
        const cp = pool.filter(u => u.code === 'CAR' || u.code === 'BTL');
        if (cp.length) return cp[Math.floor(Math.random() * cp.length)];
      }
      return pool[Math.floor(Math.random() * pool.length)];
    };

    let wins = 0, totAttLoss = 0, totDefLoss = 0;
    const survByCode = {};
    for (let k = 0; k < trials; k++) {
      const aL = [];
      attFight.forEach(u => {
        for (let i = 0; i < u.count; i++) {
          const deadAA = aaGuns > 0 && UNITS[u.code].cls === 'air' && Math.floor(Math.random() * 100) <= aaGuns;
          if (deadAA) totAttLoss += unitCost(u.nation, u.code);
          else aL.push({ code: u.code, nation: u.nation, cost: unitCost(u.nation, u.code), dead: false });
        }
      });
      const dL = [];
      defFight.forEach(u => {
        for (let i = 0; i < u.count; i++) {
          dL.push({ code: u.code, nation: u.nation, cost: unitCost(u.nation, u.code), dead: false, subKill: false });
        }
      });
      const maxRounds = opts.amphibious ? 12 : 1;
      for (let r = 0; r < maxRounds; r++) {
        for (let i = 0; i < aL.length; i++) {
          const a = aL[i]; if (a.dead || a.code !== 'SUB') continue;
          const tgs = dL.filter(d => !d.dead);
          const t = pickTgt('SUB', tgs, false); if (!t) break;
          if (Math.floor(Math.random() * 100) <= hitP(a.nation, 'SUB', t.nation, t.code, true)) { t.dead = true; t.subKill = true; totDefLoss += t.cost; }
        }
        for (let i = 0; i < aL.length; i++) {
          const a = aL[i]; if (a.dead || a.code === 'SUB') continue;
          const tgs = dL.filter(d => !d.dead);
          const t = pickTgt(a.code, tgs, opts.kamikaze); if (!t) break;
          if (Math.floor(Math.random() * 100) <= hitP(a.nation, a.code, t.nation, t.code, true)) { t.dead = true; totDefLoss += t.cost; }
          if (opts.kamikaze && a.code === 'FTR') { a.dead = true; totAttLoss += a.cost; }
        }
        for (let i = 0; i < dL.length; i++) {
          const d = dL[i]; if (d.subKill) continue;
          const tgs = aL.filter(a => !a.dead);
          const t = pickTgt(d.code, tgs, false); if (!t) break;
          if (Math.floor(Math.random() * 100) <= hitP(d.nation, d.code, t.nation, t.code, false)) { t.dead = true; totAttLoss += t.cost; }
        }
        if (!dL.some(d => !d.dead) || !aL.some(a => !a.dead)) break;
        for (let i = dL.length - 1; i >= 0; i--) if (dL[i].dead) dL.splice(i, 1);
        for (let i = aL.length - 1; i >= 0; i--) if (aL[i].dead) aL.splice(i, 1);
      }
      const aliveD = dL.some(d => !d.dead);
      const aliveA = aL.filter(a => !a.dead);
      if (!aliveD && aliveA.length > 0) wins++;
      aliveA.forEach(a => {
        const key = `${a.nation}:${a.code}`;
        if (!survByCode[key]) survByCode[key] = { nation: a.nation, code: a.code, sum: 0 };
        survByCode[key].sum += 1;
      });
    }
    const survAtt = Object.values(survByCode)
      .map(x => ({ nation: x.nation, code: x.code, count: Math.max(0, Math.round(x.sum / trials)) }))
      .filter(x => x.count > 0);
    const attLossRP = totAttLoss / trials;
    const defLossRP = totDefLoss / trials;
    return { winProb: wins / trials, attLossRP, defLossRP, evRP: defLossRP - attLossRP, survAtt };
  }

  // Simulate sequential multi-stack assault {S1, S2, ...} -> T (matches real WinWar II sequential rounds!)
  function aiSimMultiStackEV(nid, stacks, dstTile, defGroups, trials, isNeutral) {
    if (stacks.length === 1) {
      return aiSimBattleEV(nid, stacks[0].units, defGroups, dstTile, { neutralTarget: isNeutral }, trials);
    }
    const s1 = aiSimBattleEV(nid, stacks[0].units, defGroups, dstTile, { neutralTarget: isNeutral }, Math.max(4, Math.floor(trials / 2)));
    const totDefRP = Math.max(1, defGroups.reduce((a, u) => a + aiUnitValueRP(u), 0));
    const remFrac = Math.max(0, 1 - s1.defLossRP / totDefRP);
    const remDef = remFrac > 0.05
      ? defGroups.map(u => ({ ...u, count: Math.max(0, Math.round(u.count * remFrac)) })).filter(u => u.count > 0)
      : [];
    const restUnits = [];
    stacks.slice(1).forEach(st => st.units.forEach(u => {
      const ex = restUnits.find(x => x.code === u.code && x.nation === u.nation);
      if (ex) ex.count += u.count;
      else restUnits.push({ nation: u.nation, code: u.code, count: u.count });
    }));
    const s2 = remDef.length > 0
      ? aiSimBattleEV(nid, restUnits, remDef, dstTile, { neutralTarget: isNeutral }, Math.max(4, Math.floor(trials / 2)))
      : { winProb: 1, attLossRP: 0, defLossRP: 0, evRP: 0, survAtt: restUnits };
    const winProb = Math.min(1, s1.winProb + (1 - s1.winProb) * s2.winProb);
    const attLossRP = s1.attLossRP + (1 - s1.winProb) * s2.attLossRP;
    const defLossRP = s1.defLossRP + (1 - s1.winProb) * s2.defLossRP;
    const survAtt = (s1.winProb > 0.5 ? s1.survAtt : []).concat(s2.survAtt || []);
    return { winProb, attLossRP, defLossRP, evRP: defLossRP - attLossRP, survAtt };
  }

  // 1-ply opponent counter-attack lookahead on a tile after we occupy it with `survUnits`
  function aiCounterThreatLossRP(nid, tile, survUnits, excludeSrcCodes, trials) {
    if (!survUnits.length) return 0;
    const enAttackers = [];
    tile.adjacent.forEach(ac => {
      const adj = tileByCode[ac];
      if (!adj || adj.kind !== 'land' || excludeSrcCodes.has(ac)) return;
      adj.units.forEach(u => {
        if (u.count > 0 && isHostile(nid, u.nation) && UNITS[u.code].cls === 'land' && isUnitVisibleTo(u, nid)) {
          enAttackers.push({ nation: u.nation, code: u.code, count: u.count });
        }
      });
    });
    if (!enAttackers.length) return 0;
    const enSim = aiSimBattleEV(enAttackers[0].nation, enAttackers, survUnits, tile, {}, Math.max(4, Math.floor(trials / 3)));
    const tileWorth = tile.value * 2.1 + tile.factories * 2.2;
    return enSim.defLossRP + enSim.winProb * tileWorth;
  }

  function aiRuleWeight(natId, tileName) {
    const key = natId === 'RUS' ? 'RUS' : (natId === 'IT' ? 'ITL' : natId);
    let add = 0, mult = 1.0;
    D.rules.forEach(r => {
      if (r.nation !== key) return;
      const match = r.mode === '=' ? (tileName === r.target) : tileName.includes(r.target);
      if (match) { add += r.add; mult *= r.mult; }
    });
    return { add, mult };
  }

  function aiFreeStripCap(tile, nid) {
    if (!tile || tile.kind !== 'land' || tile.airStrips <= 0) return 0;
    const friendly = sideOf(tile.nation) !== 'neutral' &&
      (state.freeForAll ? tile.nation === nid : sideOf(tile.nation) === sideOf(nid));
    if (!friendly) return 0;
    const used = tile.units.reduce((a, u) => {
      if (u.count <= 0 || UNITS[u.code].cls !== 'air') return a;
      const sameSide = state.freeForAll ? u.nation === nid : sideOf(u.nation) === sideOf(nid);
      return sameSide ? a + u.count : a;
    }, 0);
    return Math.max(0, tile.airStrips - used);
  }

  function aiFreeCarrierCap(tile, nid) {
    if (!tile) return 0;
    const cap = tile.units.reduce((a, u) => a + (u.nation === nid && u.code === 'CAR' ? u.count * 4 : 0), 0);
    const used = tile.units.reduce((a, u) => a + (u.nation === nid && u.code === 'FTR' ? u.count : 0), 0);
    return Math.max(0, cap - used);
  }

  function aiExpectedPower(list, isAtk, defList = []) {
    const listHasSea = list.some(u => u.count > 0 && UNITS[u.code].cls === 'sea');
    const hasDefLand = defList.some(u => UNITS[u.code].cls === 'land' && u.count > 0);
    const hasDefSub = defList.some(u => u.code === 'SUB' && u.count > 0);
    const onlyDefAir = defList.length > 0 && defList.every(u => UNITS[u.code].cls === 'air');
    return list.reduce((sum, u) => {
      if (u.count <= 0) return sum;
      const cls = UNITS[u.code].cls;
      if (listHasSea && cls === 'land') return sum;
      let v = isAtk ? unitAtk(u.nation, u.code) : unitDef(u.nation, u.code);
      if (cls === 'land' && onlyDefAir) v *= 0.5;
      if (isAtk && hasDefSub && !hasDefLand && defList.every(d => d.code === 'SUB') && u.code !== 'SUB') v *= 0.5;
      if (isAtk && u.code === 'SUB') v *= 1.15; // first-strike value
      return sum + u.count * v;
    }, 0);
  }

  function aiTileThreat(tile, nid) {
    let threat = 0;
    tile.adjacent.forEach(c => {
      const adj = tileByCode[c];
      if (!adj) return;
      const enemies = visibleEnemyUnitsOf(adj, nid);
      if (!enemies.length) return;
      // Only count land/air threats against land tiles, sea/air against sea tiles
      const rel = enemies.filter(u => {
        const cls = UNITS[u.code].cls;
        return tile.kind === 'land' ? (cls === 'land' || cls === 'air') : (cls === 'sea' || cls === 'air');
      });
      threat += aiExpectedPower(rel, true);
    });
    return threat;
  }

  function aiBuildBfs(isTarget, canPass) {
    const dist = {};
    const q = [];
    state.tiles.forEach(t => {
      if (isTarget(t)) { dist[t.code] = 0; q.push(t); }
    });
    let head = 0;
    while (head < q.length) {
      const cur = q[head++];
      const cd = dist[cur.code];
      cur.adjacent.forEach(ac => {
        if (dist[ac] !== undefined) return;
        const nt = tileByCode[ac];
        if (!nt || !canPass(nt)) return;
        dist[ac] = cd + 1;
        q.push(nt);
      });
    }
    return dist;
  }

  function aiAirReachable(startTile, maxMove) {
    const dist = { [startTile.code]: 0 };
    const q = [startTile];
    let head = 0;
    while (head < q.length) {
      const cur = q[head++];
      const cd = dist[cur.code];
      if (cd >= maxMove) continue;
      cur.adjacent.forEach(ac => {
        if (dist[ac] !== undefined) return;
        if (!tileByCode[ac]) return;
        dist[ac] = cd + 1;
        q.push(tileByCode[ac]);
      });
    }
    return dist;
  }

  function aiFindAirPath(startTile, targetCode, maxMove) {
    if (startTile.code === targetCode) return [startTile.code];
    const prev = { [startTile.code]: null };
    const dist = { [startTile.code]: 0 };
    const q = [startTile];
    let head = 0;
    while (head < q.length) {
      const cur = q[head++];
      const cd = dist[cur.code];
      if (cd >= maxMove) continue;
      for (const ac of cur.adjacent) {
        if (dist[ac] !== undefined || !tileByCode[ac]) continue;
        dist[ac] = cd + 1;
        prev[ac] = cur.code;
        if (ac === targetCode) {
          const path = [];
          let p = ac;
          while (p !== null) { path.push(p); p = prev[p]; }
          return path.reverse();
        }
        q.push(tileByCode[ac]);
      }
    }
    return null;
  }

  function aiSetOnlyActive(tile, nid, pred) {
    tile.units.forEach(u => {
      u.active = (u.nation === nid && u.count > 0 && pred(u));
    });
  }

  function aiMoveAlongAirPath(nid, path, pred, opts = {}) {
    if (!path || path.length < 2) return false;
    let cur = path[0];
    for (let i = 1; i < path.length; i++) {
      const next = path[i];
      const src = tileByCode[cur];
      const dst = tileByCode[next];
      if (!src || !dst) return false;
      aiSetOnlyActive(src, nid, u => u.move >= 1 && pred(u));
      const act = unitsOf(src, nid, true);
      if (!act.length) return false;
      const isLast = (i === path.length - 1);
      executeMove(cur, next, isLast ? opts : {});
      if (isLast && opts.airStrike) {
        // Stay in next if surviving
        return dst.units.some(u => u.nation === nid && u.count > 0 && pred(u));
      }
      cur = next;
    }
    return true;
  }

  function aiNearestFriendlyAirBase(fromTile, nid, code, maxDist, excludeFull = true) {
    const reach = aiAirReachable(fromTile, maxDist);
    let best = null, bestScore = 9999;
    Object.entries(reach).forEach(([tc, d]) => {
      const t = tileByCode[tc];
      if (!t || d > maxDist) return;
      const freeStrip = aiFreeStripCap(t, nid);
      const freeCar = (code === 'FTR') ? aiFreeCarrierCap(t, nid) : 0;
      if (excludeFull && freeStrip <= 0 && freeCar <= 0) return;
      if (!excludeFull && !(t.kind === 'land' && t.airStrips > 0 && (state.freeForAll ? t.nation === nid : sideOf(t.nation) === sideOf(nid))) && freeCar <= 0) return;
      const sc = d - (freeStrip > 0 ? 0.2 : 0);
      if (sc < bestScore) { bestScore = sc; best = { tile: t, dist: d, cap: freeStrip + freeCar }; }
    });
    return best;
  }

  function aiDoEconomy(nid, cfg) {
    const n = state.nations[nid];
    // 1. Atomic Research (Hard/Master: max 1 click/turn because binary-verified 1/step makes multi-clicks wasteful!)
    if (cfg.useAtomic && !n.hasAtomBomb && state.turn >= 3 && n.resources >= 28) {
      n.resources -= 2;
      n.atomicSpentThisTurn++;
      n.atomicProgress = +(n.atomicProgress + 1.0 / n.atomicSpentThisTurn).toFixed(4);
    }

    // 2. Grant RP to a struggling frontline ally (e.g., USA -> UK/RUS, GER -> IT)
    if (cfg.useGrant && !state.freeForAll && n.resources >= 34 && n.commit >= 0.7) {
      const allies = TURN_ORDER
        .filter(id => id !== nid && sideOf(id) === n.side)
        .map(id => state.nations[id])
        .filter(a => {
          const ownsAny = state.tiles.some(t => t.kind === 'land' && t.nation === a.id && t.factories > 0);
          return ownsAny && a.resources < 12;
        })
        .sort((a, b) => a.resources - b.resources);
      if (allies.length) {
        const amt = Math.min(10, Math.floor((n.resources - 24) * 0.4));
        if (amt >= 4) {
          n.resources -= amt;
          allies[0].grantedPending = (allies[0].grantedPending || 0) + amt;
        }
      }
    }

    const myLand = state.tiles.filter(t => t.kind === 'land' && t.nation === nid);
    if (!myLand.length) return;

    // 3. Infrastructure: react to exact v3.07 cost events (9/A/B)!
    // During half-price Event A (GERMSTAL), buy units instead of factories;
    // during inflated Event 9/B, prefer Factories (still 8 RP) over 2x-3x overpriced units!
    const infCost = unitCost(nid, 'INF');
    const unitDiscounted = infCost < 2;
    const unitInflated = infCost > 2;
    if (cfg.buildInfra && !unitDiscounted && n.resources >= 14) {
      const totOwnedFac = myLand.reduce((a, t) => a + t.factories, 0);
      if ((unitInflated || totOwnedFac < Math.ceil(n.resources / 2)) && n.resources >= (unitInflated ? 12 : 20)) {
        const facCands = myLand
          .filter(t => t.value >= 3 && t.factories < Math.min(26, t.value * 2))
          .map(t => ({ t, threat: aiTileThreat(t, nid) }))
          .sort((a, b) => (b.t.value - b.threat * 0.015) - (a.t.value - a.threat * 0.015));
        if (facCands.length) {
          const ft = facCands[0].t;
          const maxNew = Math.min(cfg.maxFactories, Math.floor((n.resources - (unitInflated ? 4 : 12)) / 10));
          for (let i = 0; i < maxNew; i++) {
            if (n.resources < 8) break;
            n.resources -= 8;
            ft.factories++;
            ft.unitsBuilt++; // unusable until next turn
          }
        }
      }
      // Build Air Strip if a major hub is capped or empty
      if (n.resources >= 16) {
        const stripHub = myLand
          .filter(t => t.factories >= 4 && aiFreeStripCap(t, nid) <= 1 && t.airStrips < 18)
          .sort((a, b) => b.value - a.value)[0];
        if (stripHub && (nid === 'GER' || nid === 'UK' || nid === 'USA' || nid === 'JAP')) {
          n.resources -= 4;
          stripHub.airStrips++;
        }
      }
    }

    // 4. Deterministic role-aware Unit Production (eliminates random build coin-flips that drowned out
    // search depth; honors exact v3.07 discounts, Events 9/A/B/G/K/Q, Atomic BOM need, and port safety!)
    const myFactories = myLand.filter(t => t.factories > 0 && t.unitsBuilt < t.factories)
      .sort((a, b) => (aiTileThreat(b, nid) > 0 ? 1 : 0) - (aiTileThreat(a, nid) > 0 ? 1 : 0) || b.value - a.value);
    const countMy = (c) => state.tiles.reduce((a, t) => a + t.units.reduce((s, u) => s + (u.nation === nid && u.code === c ? u.count : 0), 0), 0);
    let totalTrn = countMy('TRN');
    let totalSub = countMy('SUB');
    let totalBom = countMy('BOM');
    let totalFtr = countMy('FTR');
    let totalDes = countMy('DES');
    let totalCap = countMy('BTL') + countMy('CAR');
    let totalInf = countMy('INF');
    let totalArm = countMy('ARM');
    const navalNation = ['USA', 'UK', 'JAP', 'IT'].includes(nid);
    const usaCodeBoost = (nid === 'USA' && state.usaCodeBonus);
    const alliedB17 = (state.activeEventId === 'K' && n.side === 'allies');
    const subGoal = (state.activeEventId === 'G' && n.side === 'axis') ? 7 : ((nid === 'GER' || nid === 'JAP' || nid === 'USA') ? 5 : 1);
    const trnGoal = navalNation ? (nid === 'JAP' ? 6 : 5) : 1;
    const bomGoal = alliedB17 ? 3 : 0;

    for (const t of myFactories) {
      const portTile = t.port ? tileByCode[t.port] : null;
      const hasPort = !!portTile && !visibleEnemyUnitsOf(portTile, nid).some(u => UNITS[u.code].cls === 'sea');
      const threat = aiTileThreat(t, nid);
      const myDefHere = aiExpectedPower(t.units.filter(u => u.nation === nid && UNITS[u.code].cls !== 'sea'), false);
      const underThreat = threat > myDefHere * 0.75;
      const underBombard = portTile && visibleEnemyUnitsOf(portTile, nid).some(u => u.code === 'BTL');

      while (t.unitsBuilt < t.factories && n.resources >= infCost) {
        const hasStripSlot = aiFreeStripCap(t, nid) > 0;
        const totLand = Math.max(1, totalInf + totalArm);
        let code = 'INF';

        if (hasStripSlot && n.hasAtomBomb && totalBom === 0 && n.resources >= unitCost(nid, 'BOM')) {
          code = 'BOM';
        } else if (underThreat && myDefHere < threat * 1.2) {
          if (hasStripSlot && underBombard && nid === 'GER' && totalFtr < 10 && n.resources >= unitCost(nid, 'FTR')) code = 'FTR';
          else code = (totalArm / totLand < 0.25 && n.resources >= unitCost(nid, 'ARM')) ? 'ARM' : 'INF';
        } else if (hasStripSlot && totalBom < bomGoal && n.resources >= unitCost(nid, 'BOM')) {
          code = 'BOM';
        } else if (hasPort && cfg.useTransports && navalNation && totalTrn < trnGoal && n.resources >= unitCost(nid, 'TRN')) {
          code = 'TRN';
        } else if (hasPort && cfg.useSubBlockade && totalSub < subGoal && n.resources >= unitCost(nid, 'SUB') && totalSub < Math.floor(totLand / 6)) {
          code = 'SUB';
        } else if (hasPort && navalNation && usaCodeBoost && totalDes < Math.floor(totLand / 5) && n.resources >= unitCost(nid, 'DES')) {
          code = 'DES';
        } else if (hasPort && navalNation && usaCodeBoost && totalCap < Math.floor(totLand / 10) && n.resources >= unitCost(nid, 'BTL')) {
          code = (totalCap % 2 === 0) ? 'BTL' : 'CAR';
        } else if (hasPort && navalNation && totalDes < 4 && n.resources >= unitCost(nid, 'DES')) {
          code = 'DES';
        } else if (hasStripSlot && n.resources >= unitCost(nid, 'FTR') && totalFtr < (nid === 'GER' ? (underBombard ? 10 : 8) : 6) && totalFtr < Math.floor(totLand / (nid === 'GER' ? 3.5 : 5))) {
          code = 'FTR';
        } else if (n.resources >= unitCost(nid, 'ARM') && totalArm / totLand < 0.38) {
          code = 'ARM';
        }

        const cost = unitCost(nid, code);
        if (n.resources < cost) code = 'INF';
        if (UNITS[code].cls === 'sea' && !hasPort) code = 'INF';
        if (UNITS[code].cls === 'air' && !hasStripSlot) code = 'INF';
        if (n.resources < unitCost(nid, code)) break;

        const dst = UNITS[code].cls === 'sea' ? portTile : t;
        n.resources = +(n.resources - unitCost(nid, code)).toFixed(4);
        t.unitsBuilt++;
        if (code === 'TRN') totalTrn++;
        else if (code === 'SUB') totalSub++;
        else if (code === 'BOM') totalBom++;
        else if (code === 'FTR') totalFtr++;
        else if (code === 'DES') totalDes++;
        else if (code === 'BTL' || code === 'CAR') totalCap++;
        else if (code === 'ARM') totalArm++;
        else totalInf++;
        mergeUnit(dst, { nation: nid, code, count: 1, move: 0, active: false, bombed: false });
      }
    }
  }

  function aiDoBombard(nid, cfg, adj, logs) {
    if (!cfg.useBombard) return;
    state.tiles.filter(t => t.kind === 'sea').forEach(src => {
      // Binary-verified in winwar2.exe seg6:0x1855: Shore Bombard fires active BTLs only!
      const btls = src.units.filter(u => u.nation === nid && u.code === 'BTL' && u.active && !u.bombed && u.count > 0);
      if (!btls.length) return;
      const targets = src.adjacent
        .map(c => tileByCode[c])
        .filter(d => d && d.kind === 'land' && enemyUnitsOf(d, nid).some(u => UNITS[u.code].cls === 'land'))
        .sort((a, b) => {
          // Prioritize highest expected killed RP (~11% per enemy land unit * unitCost)
          const rpa = enemyUnitsOf(a, nid).reduce((s, u) => s + (UNITS[u.code].cls === 'land' ? u.count * unitCost(u.nation, u.code) : 0), 0);
          const rpb = enemyUnitsOf(b, nid).reduce((s, u) => s + (UNITS[u.code].cls === 'land' ? u.count * unitCost(u.nation, u.code) : 0), 0);
          return rpb - rpa;
        });
      if (!targets.length) return;
      const dst = targets[0];
      btls.forEach(u => u.bombed = true);
      const totalBtl = btls.reduce((a, u) => a + u.count, 0);
      const enemyLand = dst.units.filter(u => isHostile(nid, u.nation) && UNITS[u.code].cls === 'land' && u.count > 0);
      const killed = rollShoreBombard(totalBtl, enemyLand);
      cleanupTile(dst);
      if (killed > 0) logs.push(`${adj} battleships bombarded ${dst.name} (-${killed} units)!`);
    });
  }

  function aiDoAirOps(nid, cfg, adj, logs) {
    const n = state.nations[nid];
    // A. Strategic Bombing & Atomic Bomb (with return to base!)
    if (cfg.useBomb) {
      state.tiles.filter(t => t.kind === 'land' && t.nation === nid).forEach(src => {
        const bmbs = src.units.filter(u => u.nation === nid && u.code === 'BOM' && !u.bombed && u.move >= 2 && u.count > 0);
        if (!bmbs.length) return;
        const mv = minMove(bmbs);
        const reach = aiAirReachable(src, Math.floor(mv / 2));
        const targets = Object.entries(reach)
          .map(([tc, d]) => ({ t: tileByCode[tc], d }))
          .filter(({ t, d }) => t && d >= 1 && t.kind === 'land' && isHostile(nid, t.nation) && (t.factories > 0 || t.value >= 4))
          // Binary-verified: AA is only ~1%/gun (NOT 4.5x!); prioritize high value/factory targets
          .sort((a, b) => (b.t.value + b.t.factories * 2.2 - b.t.aaGuns * 0.25) - (a.t.value + a.t.factories * 2.2 - a.t.aaGuns * 0.25));
        if (!targets.length) return;
        const pick = targets[0];
        const pathOut = aiFindAirPath(src, pick.t.code, mv);
        if (!pathOut) return;
        const remAfterOut = mv - (pathOut.length - 1);
        const backBase = aiNearestFriendlyAirBase(pick.t, nid, 'BOM', remAfterOut, false);
        if (!backBase) return;

        aiMoveAlongAirPath(nid, pathOut, u => u.code === 'BOM' && !u.bombed);
        const over = pick.t.units.filter(u => u.nation === nid && u.code === 'BOM' && !u.bombed && u.count > 0);
        const nB = over.reduce((a, u) => a + u.count, 0);
        if (nB > 0) {
          if (n.hasAtomBomb && cfg.useAtomic && pick.t.value >= 6) {
            over[0].bombed = true;
            const red = applyAtomicBombDamage(pick.t);
            logs.push(`${adj} dropped an ATOMIC BOMB on ${pick.t.name}! (-${red} value)`);
          } else {
            over.forEach(u => u.bombed = true);
            const { dmg } = rollStrategicBomb(pick.t, nB, nid);
            logs.push(`${adj} Bombers have bombed ${pick.t.name}! (${dmg} dmg)`);
          }
          const backPath = aiFindAirPath(pick.t, backBase.tile.code, remAfterOut);
          if (backPath) aiMoveAlongAirPath(nid, backPath, u => u.code === 'BOM');
        }
      });
    }

    // B. Calculated Fighter Air Strikes (and Japanese Kamikaze Turn 4+!)
    state.tiles.forEach(src => {
      const ftrs = src.units.filter(u => u.nation === nid && u.code === 'FTR' && u.move >= 2 && u.count > 0);
      if (!ftrs.length) return;
      const myP = aiExpectedPower(ftrs, true);
      const isJapKamikaze = (nid === 'JAP' && state.turn >= 4 && cfg.useKamikaze);

      let best = null, bestScore = -999;
      src.adjacent.forEach(ac => {
        const dst = tileByCode[ac];
        if (!dst) return;
        const enemies = visibleEnemyUnitsOf(dst, nid);
        if (!enemies.length) return;
        const hasCapShip = enemies.some(u => u.code === 'CAR' || u.code === 'BTL');
        if (dst.kind === 'sea' && isJapKamikaze && hasCapShip && ftrs.reduce((a, u) => a + u.count, 0) >= 1) {
          best = { dst, kamikaze: true }; bestScore = 9999; return;
        }
        if (cfg.mcTrials > 0) {
          const sim = aiSimBattleEV(nid, ftrs, enemies, dst, {}, Math.min(20, cfg.mcTrials));
          if (sim.evRP >= 0.5 || (sim.winProb >= 0.72 && sim.evRP >= -1.0)) {
            let sc = sim.evRP * 2.0 + sim.winProb * 6 + (dst.kind === 'sea' ? 2 : 0);
            // High bonus for attacking enemy BTLs bombarding our coastal stacks (saves ~11%/BTL/turn!)
            if (dst.kind === 'sea') {
              const enBtls = enemies.reduce((s, u) => s + (u.code === 'BTL' ? u.count : 0), 0);
              if (enBtls > 0) {
                const maxFriendlyCoast = dst.adjacent.reduce((mx, c) => {
                  const lt = tileByCode[c];
                  if (!lt || lt.kind !== 'land' || sideOf(lt.nation) !== sideOf(nid)) return mx;
                  const lc = lt.units.reduce((s, u) => s + (sideOf(u.nation) === sideOf(nid) && UNITS[u.code].cls === 'land' ? u.count : 0), 0);
                  return Math.max(mx, lc);
                }, 0);
                if (maxFriendlyCoast >= 6) sc += Math.min(20, enBtls * maxFriendlyCoast * 0.25);
              }
            }
            // Deeper levels value air strikes that unlock high-value frontline breakthroughs
            if (cfg.searchPlies > 1 && dst.kind === 'land') {
              const frontBonus = (dst.value * 0.9 + dst.factories * 1.1) * Math.min(1, sim.defLossRP / 12);
              sc += frontBonus * (cfg.searchPlies / 10);
            }
            if (sc > bestScore) { bestScore = sc; best = { dst, kamikaze: false }; }
          }
        } else {
          const enDef = aiExpectedPower(enemies, false, ftrs);
          const aaPenalty = (dst.kind === 'land' ? dst.aaGuns * 2 : 0);
          const effMyP = myP - aaPenalty;
          if (effMyP >= enDef * cfg.airRatio) {
            const sc = effMyP - enDef + (dst.kind === 'sea' ? 25 : 0);
            if (sc > bestScore) { bestScore = sc; best = { dst, kamikaze: false }; }
          }
        }
      });

      if (best) {
        aiSetOnlyActive(src, nid, u => u.code === 'FTR' && u.move >= 2);
        if (best.kamikaze) {
          logs.push(`${adj} launches Kamikaze attack near ${nearLandName(best.dst)}!`);
          executeMove(src.code, best.dst.code, { kamikaze: true });
        } else {
          logs.push(`${adj} air units engage enemy forces near ${nearLandName(best.dst)}!`);
          executeMove(src.code, best.dst.code, { airStrike: true });
          const retFtrs = best.dst.units.filter(u => u.nation === nid && u.code === 'FTR' && u.move >= 1 && u.count > 0);
          if (retFtrs.length > 0) {
            const retBase = (aiFreeStripCap(src, nid) > 0 || aiFreeCarrierCap(src, nid) > 0)
              ? src
              : aiNearestFriendlyAirBase(best.dst, nid, 'FTR', minMove(retFtrs), true)?.tile;
            if (retBase) {
              const retPath = aiFindAirPath(best.dst, retBase.code, minMove(retFtrs));
              if (retPath) aiMoveAlongAirPath(nid, retPath, u => u.code === 'FTR' && u.move >= 1);
            }
          }
        }
      }
    });

    // C. Forward-base excess idle air units closer to the front (Hard/Master)
    if (cfg.useRearMarch) {
      const airDist = aiBuildBfs(
        t => t.kind === 'land' && isHostile(nid, t.nation),
        () => true
      );
      state.tiles.filter(t => t.kind === 'land' && t.nation === nid).forEach(src => {
        const curDist = airDist[src.code];
        if (curDist === undefined || curDist <= 1) return;
        const ftrs = src.units.filter(u => u.nation === nid && u.code === 'FTR' && u.move >= 2 && u.count > 0);
        if (!ftrs.length) return;
        const mv = minMove(ftrs);
        const reach = aiAirReachable(src, mv);
        let bestDst = null, bestD = curDist;
        Object.entries(reach).forEach(([tc, d]) => {
          const nt = tileByCode[tc];
          if (!nt || d === 0 || nt.kind !== 'land') return;
          if (aiFreeStripCap(nt, nid) <= 0) return;
          const fd = airDist[tc];
          if (fd !== undefined && fd < bestD) { bestD = fd; bestDst = nt; }
        });
        if (bestDst) {
          const free = aiFreeStripCap(bestDst, nid);
          const ftr = ftrs[0];
          const send = Math.min(ftr.count, free);
          if (send > 0) {
            if (ftr.count > send) {
              mergeUnit(src, { nation: nid, code: 'FTR', count: ftr.count - send, move: ftr.move, active: false, bombed: false });
              ftr.count = send;
            }
            const path = aiFindAirPath(src, bestDst.code, mv);
            if (path && path.length >= 2) {
              // Move ONLY the exact split stack (prevents re-activating other FTRs and overflowing destination Air Strips!)
              let curTile = src;
              let mover = ftr;
              for (let pi = 1; pi < path.length; pi++) {
                const nxt = tileByCode[path[pi]];
                if (!nxt || !mover || mover.count <= 0 || mover.move < 1) break;
                aiSetOnlyActive(curTile, nid, u => u === mover);
                executeMove(curTile.code, nxt.code);
                mover = nxt.units.find(u => u.nation === nid && u.code === 'FTR' && u.move >= 0 && u.count === send)
                  || nxt.units.find(u => u.nation === nid && u.code === 'FTR' && u.count > 0);
                curTile = nxt;
              }
            }
          }
        }
      });
    }

    // D. Emergency rescue helper (also invoked at end of runAI so planes never strand after naval/land shifts!)
    aiRescueUnbasedAir(nid);
  }

  function aiRescueUnbasedAir(nid) {
    const unbased = findUnbasedAir(nid);
    unbased.forEach(entry => {
      const t = entry.tile;
      let excess = entry.ftrs + entry.bmbs;
      const airUnits = t.units
        .filter(u => u.nation === nid && UNITS[u.code].cls === 'air' && u.move >= 1 && u.count > 0)
        .sort((a, b) => (a.code === 'BOM' ? -1 : 1) - (b.code === 'BOM' ? -1 : 1));
      for (const u of airUnits) {
        if (excess <= 0) break;
        const base = aiNearestFriendlyAirBase(t, nid, u.code, u.move, true);
        if (!base || base.cap <= 0) continue;
        const send = Math.min(u.count, excess, base.cap);
        if (send <= 0) continue;
        const path = aiFindAirPath(t, base.tile.code, u.move);
        if (!path || path.length < 2) continue;
        if (u.count > send) {
          mergeUnit(t, { nation: nid, code: u.code, count: u.count - send, move: u.move, active: false, bombed: false });
          u.count = send;
        }
        aiSetOnlyActive(t, nid, x => x === u);
        executeMove(t.code, path[1]);
        let curT = tileByCode[path[1]];
        for (let pi = 2; pi < path.length; pi++) {
          const mvU = curT && curT.units.find(x => x.nation === nid && x.code === u.code && x.move >= 1 && x.count > 0);
          if (!mvU) break;
          aiSetOnlyActive(curT, nid, x => x === mvU);
          executeMove(curT.code, path[pi]);
          curT = tileByCode[path[pi]];
        }
        excess -= send;
      }
    });
  }

  function aiDoTransportOps(nid, cfg, adj, logs) {
    if (!cfg.useTransports) return;
    // A. Unload embarked land units from sea zones onto adjacent enemy/neutral/frontline coasts
    state.tiles.filter(t => t.kind === 'sea').forEach(src => {
      const embarked = src.units.filter(u => u.nation === nid && UNITS[u.code].cls === 'land' && u.move >= 1 && u.count > 0);
      if (!embarked.length) return;
      const myP = aiExpectedPower(embarked, true);
      let bestDst = null, bestScore = -999;
      src.adjacent.forEach(ac => {
        const dst = tileByCode[ac];
        if (!dst || dst.kind !== 'land') return;
        const enemies = enemyUnitsOf(dst, nid);
        if (isHostile(nid, dst.nation)) {
          const enP = aiExpectedPower(enemies, false, embarked);
          if (enemies.length === 0) {
            const sc = 300 + dst.value * 20;
            if (sc > bestScore) { bestScore = sc; bestDst = dst; }
          } else if (myP >= enP * (cfg.landAtkRatio + 0.1)) {
            const sc = 150 + dst.value * 12 + (myP - enP) * 0.5;
            if (sc > bestScore) { bestScore = sc; bestDst = dst; }
          }
        } else if (sideOf(dst.nation) === 'neutral' && canAttackNeutral(nid) && dst.value >= cfg.neutralMinVal) {
          const enP = aiExpectedPower(neutralUnitsOf(dst, nid), false, embarked);
          if (myP >= enP * cfg.landAtkRatio) {
            const sc = 120 + dst.value * 15;
            if (sc > bestScore) { bestScore = sc; bestDst = dst; }
          }
        }
      });
      if (bestDst) {
        aiSetOnlyActive(src, nid, u => UNITS[u.code].cls === 'land' && u.move >= 1);
        const hadEnemy = enemyUnitsOf(bestDst, nid).length > 0 || sideOf(bestDst.nation) === 'neutral';
        const prevOwner = bestDst.nation;
        if (hadEnemy) logs.push(`${adj} amphibious forces assault ${bestDst.name}!`);
        executeMove(src.code, bestDst.code);
        if (bestDst.nation === nid && prevOwner !== nid) {
          logs.push(`${adj} forces have conquered ${bestDst.name}!`);
        }
      }
    });

    // B. Board spare coastal land armies onto adjacent TRNs with free capacity
    const landFrontDist = aiBuildBfs(
      t => t.kind === 'land' && (isHostile(nid, t.nation) || (sideOf(t.nation) === 'neutral' && canAttackNeutral(nid) && t.value >= cfg.neutralMinVal)),
      t => t.kind === 'land'
    );
    state.tiles.filter(t => t.kind === 'land' && t.nation === nid).forEach(src => {
      // Only embark from coastal hubs not directly on an active enemy land border
      if ((landFrontDist[src.code] ?? 99) <= 1) return;
      const freeSea = src.adjacent
        .map(c => tileByCode[c])
        .find(s => s && s.kind === 'sea' && transportCapacity(s, nid) - landWeight(s, nid) >= 1 && visibleEnemyUnitsOf(s, nid).length === 0);
      if (!freeSea) return;
      const availSlots = transportCapacity(freeSea, nid) - landWeight(freeSea, nid);
      const land = src.units.filter(u => u.nation === nid && UNITS[u.code].cls === 'land' && u.move >= 1 && u.count > 0);
      if (!land.length) return;
      // Keep minimum garrison on capital — sum across ALL INF stacks (fixes EUSA split-stack boarding bug!)
      const keepInf = src.capital ? 3 : 0;
      const infStacks = land.filter(u => u.code === 'INF');
      const totalInf = infStacks.reduce((s, u) => s + u.count, 0);
      if (totalInf <= keepInf) return;
      let load = Math.min(availSlots, totalInf - keepInf);
      if (load <= 0) return;
      aiSetOnlyActive(src, nid, () => false);
      for (const inf of infStacks) {
        if (load <= 0) break;
        const take = Math.min(inf.count, load);
        if (take < inf.count) {
          mergeUnit(src, { nation: nid, code: 'INF', count: inf.count - take, move: inf.move, active: false, bombed: false });
          inf.count = take;
        }
        inf.active = true;
        load -= take;
      }
      executeMove(src.code, freeSea.code);
    });

    // C. Sail loaded TRNs toward hostile coastal sea zones
    const seaCoastDist = aiBuildBfs(
      t => t.kind === 'sea' && t.adjacent.some(ac => {
        const l = tileByCode[ac];
        return l && l.kind === 'land' && isHostile(nid, l.nation);
      }),
      t => t.kind === 'sea'
    );
    state.tiles.filter(t => t.kind === 'sea').forEach(src => {
      const hasTrn = src.units.some(u => u.nation === nid && u.code === 'TRN' && u.move >= 1 && u.count > 0);
      const hasCargo = landWeight(src, nid) > 0;
      if (!hasTrn || !hasCargo) return;
      const curD = seaCoastDist[src.code];
      if (curD === undefined || curD === 0) return;
      const next = src.adjacent
        .map(c => tileByCode[c])
        .filter(d => d && d.kind === 'sea' && visibleEnemyUnitsOf(d, nid).length === 0 && (seaCoastDist[d.code] ?? 99) < curD)
        .sort((a, b) => (seaCoastDist[a.code] ?? 99) - (seaCoastDist[b.code] ?? 99))[0];
      if (next) {
        aiSetOnlyActive(src, nid, u => UNITS[u.code].cls === 'sea' && u.move >= 1);
        executeMove(src.code, next.code);
      }
    });
  }

  // --- Lightweight Mini-Board N-Ply Alternating Rollout Engine (1 / 5 / 10 / 15-ply) ---
  // Purely numeric combined-arms projection (strictly obeys Stealth Subs, Land-vs-Air halving,
  // Winter RUS-only halving, US/USSR attack-triggered commitment jump, Vichy France, and
  // compounding territory income with horizon-effect smoothing!).
  function aiMakeMiniBoard(viewerNid) {
    const landTiles = state.tiles.filter(t => t.kind === 'land');
    const idxByCode = {};
    landTiles.forEach((t, i) => { idxByCode[t.code] = i; });
    const nodes = landTiles.map(t => {
      const sd = sideOf(t.nation);
      let atkP = 0, defP = 0, rp = 0, airAtkP = 0, airDefP = 0, airRP = 0, armShare = 0, landCnt = 0;
      t.units.forEach(u => {
        if (u.count <= 0 || !isUnitVisibleTo(u, viewerNid)) return;
        const cls = UNITS[u.code].cls;
        if (cls === 'sea') return;
        if (cls === 'land') {
          atkP += u.count * unitAtk(u.nation, u.code);
          defP += u.count * unitDef(u.nation, u.code);
          rp += unitCost(u.nation, u.code) * u.count;
          landCnt += u.count;
          if (u.code === 'ARM') armShare += u.count;
        } else if (cls === 'air' && u.code === 'FTR') {
          airAtkP += u.count * unitAtk(u.nation, u.code);
          airDefP += u.count * unitDef(u.nation, u.code);
          airRP += unitCost(u.nation, u.code) * u.count;
        }
      });
      let adjEnemyBtls = 0;
      if (sd === 'axis' || sd === 'allies') {
        t.adjacent.forEach(ac => {
          const at = tileByCode[ac];
          if (!at || at.kind !== 'sea') return;
          at.units.forEach(u => {
            if (u.count > 0 && u.code === 'BTL' && sideOf(u.nation) !== sd && isUnitVisibleTo(u, viewerNid)) adjEnemyBtls += u.count;
          });
        });
      }
      return {
        code: t.code,
        side: sd, // 'axis' | 'allies' | 'neutral'
        origSide: sideOf(t.origNation),
        origRus: t.origNation === 'RUS',
        origUsa: t.origNation === 'USA',
        isFra: t.code === 'FRA',
        val: t.value,
        sval: scoreVal(t),
        fac: t.factories,
        cap: t.capital ? 1 : 0,
        adjBtls: adjEnemyBtls,
        atkP, defP, rp,
        initRP: Math.max(0, rp + airRP),
        airAtkP, airDefP, airRP,
        armFrac: landCnt > 0 ? armShare / landCnt : 0,
        adj: t.adjacent.map(c => idxByCode[c]).filter(i => i !== undefined),
      };
    });
    return {
      nodes,
      idxByCode,
      axisStart: state.axisStartScore || 67,
      usCommit: state.nations.USA ? state.nations.USA.commit : 0.4,
      rusCommit: state.nations.RUS ? state.nations.RUS.commit : 0.6,
      winter: state.activeEventId === 'P',
      vichy: !!state.vichyFrance,
    };
  }

  function aiCloneMini(mb) {
    return {
      nodes: mb.nodes.map(x => ({ ...x })),
      idxByCode: mb.idxByCode,
      axisStart: mb.axisStart,
      usCommit: mb.usCommit,
      rusCommit: mb.rusCommit,
      winter: mb.winter,
      vichy: mb.vichy,
    };
  }

  function aiEvalMini(mb, mySide) {
    let axScore = 0, axInc = 0, alInc = 0, axRP = 0, alRP = 0, axFac = 0, alFac = 0, axProg = 0, alProg = 0;
    for (let i = 0; i < mb.nodes.length; i++) {
      const x = mb.nodes[i];
      const bPen = x.adjBtls > 0 ? Math.min(x.rp * 0.15, x.rp * x.adjBtls * 0.04) : 0;
      const totRP = x.rp + x.airRP;
      // Smooth partial-capture progress credit toward weakening enemy hubs (eliminates cliff-edge bias!)
      if (x.initRP >= 6 && totRP < x.initRP) {
        const dmgFrac = Math.min(1, (x.initRP - totRP) / x.initRP);
        const worth = (x.val * 1.4 + x.fac * 1.5) * dmgFrac * 0.65;
        if (x.side === 'allies') axProg += worth;
        else if (x.side === 'axis') alProg += worth;
      }
      if (x.side === 'axis') {
        axScore += x.sval; axInc += x.val; axRP += (totRP - bPen); axFac += x.fac;
      } else if (x.side === 'allies') {
        alInc += x.val; alRP += (totRP - bPen); alFac += x.fac;
      }
    }
    if (axScore >= 120) return mySide === 'axis' ? 999 : -999;
    if (axScore <= 40) return mySide === 'allies' ? 999 : -999;
    if (mb.vichy) { axInc += 3.5; alInc = Math.max(0, alInc - 3.5); }
    const alEffInc = alInc * (0.65 + 0.35 * ((mb.usCommit + mb.rusCommit) * 0.5));
    const sAxis = (axScore - 80) * 3.8 + axInc * 2.4 + axFac * 2.2 + axRP + axProg;
    const sAllies = (80 - axScore) * 3.8 + alEffInc * 2.4 + alFac * 2.2 + alRP + alProg;
    return mySide === 'axis' ? (sAxis - sAllies) : (sAllies - sAxis);
  }

  // Fast deterministic combined-arms clash on mini-board (honors Winter RUS-only, Air support,
  // US/USSR commitment trigger on attack, and Vichy France capture bonus!)
  function aiFastMiniMove(mb, srcIdx, dstIdx, frac = 0.85) {
    const s = mb.nodes[srcIdx], d = mb.nodes[dstIdx];
    if (!s || !d || s.rp <= 0.5) return false;
    const sendAtk = s.atkP * frac, sendDef = s.defP * frac, sendRP = s.rp * frac;
    if (d.side === s.side) {
      d.atkP += sendAtk; d.defP += sendDef; d.rp += sendRP;
      s.atkP -= sendAtk; s.defP -= sendDef; s.rp -= sendRP;
      return true;
    }
    // Attacking uncommitted USSR or USA jumps their commitment to 100% (resolveBattle line 495)!
    if (s.side === 'axis') {
      if (d.origRus && mb.rusCommit < 1.0) mb.rusCommit = 1.0;
      if (d.origUsa && mb.usCommit < 1.0) mb.usCommit = 1.0;
    }
    // Include supporting FTR air strike from the attacking tile (Land vs Air halved!)
    const useAir = s.airAtkP * 0.70;
    const enTotalRP = d.rp + d.airRP;
    if (enTotalRP <= 0.1) {
      d.side = s.side; d.atkP = sendAtk; d.defP = sendDef; d.rp = sendRP; d.armFrac = s.armFrac; d.initRP = sendRP;
      s.atkP -= sendAtk; s.defP -= sendDef; s.rp -= sendRP;
      if (d.isFra && s.side === 'axis') mb.vichy = true;
      return true;
    }
    const wMult = (mb.winter && d.origRus) ? 0.5 : 1.0;
    const effAttP = (sendAtk + useAir) * wMult;
    const effDefP = (d.defP + d.airDefP * 0.5) * wMult;
    const dLost = Math.min(enTotalRP, Math.max(0, (effAttP / 100) * 2.25));
    const aLost = Math.min(sendRP, Math.max(0, (effDefP / 100) * 2.05));
    const dRemFrac = Math.max(0, (enTotalRP - dLost) / Math.max(0.1, enTotalRP));
    const aRemFrac = Math.max(0, (sendRP - aLost) / Math.max(0.1, sendRP));
    if (dRemFrac <= 0.12 && aRemFrac > 0.05) {
      d.side = s.side;
      d.atkP = sendAtk * aRemFrac; d.defP = sendDef * aRemFrac; d.rp = sendRP * aRemFrac;
      d.airAtkP = 0; d.airDefP = 0; d.airRP = 0; d.armFrac = s.armFrac; d.initRP = d.rp;
      s.atkP -= sendAtk; s.defP -= sendDef; s.rp -= sendRP;
      if (d.isFra && s.side === 'axis') mb.vichy = true;
      return true;
    }
    d.atkP *= dRemFrac; d.defP *= dRemFrac; d.rp *= dRemFrac;
    d.airAtkP *= dRemFrac; d.airDefP *= dRemFrac; d.airRP *= dRemFrac;
    s.atkP = Math.max(0, s.atkP - sendAtk * (1 - aRemFrac));
    s.defP = Math.max(0, s.defP - sendDef * (1 - aRemFrac));
    s.rp = Math.max(0, s.rp - sendRP * (1 - aRemFrac));
    // Light air attrition vs enemy land (halved!) + air defense
    if (s.airRP > 0) {
      const airLossFrac = Math.min(0.28, ((d.defP * 0.5 + d.airDefP) * wMult / Math.max(1, s.airAtkP + sendAtk)) * 0.12);
      s.airAtkP *= (1 - airLossFrac); s.airDefP *= (1 - airLossFrac); s.airRP *= (1 - airLossFrac);
    }
    return (dLost > 0 || aLost > 0);
  }

  // Compound territory income into frontline hubs once per full simulated round (drives Axis blitz urgency & Allied scaling!)
  function aiMiniCompoundIncome(mb) {
    let axScore = 0;
    const bestAx = { i: -1, sc: -1 }, bestAl = { i: -1, sc: -1 };
    let axInc = 0, alInc = 0;
    for (let i = 0; i < mb.nodes.length; i++) {
      const x = mb.nodes[i];
      if (x.side === 'axis') {
        axScore += x.sval; axInc += x.val;
        const front = x.adj.some(j => mb.nodes[j].side !== 'axis') ? 1 : 0;
        const sc = x.fac * 2 + front * 10 + x.val;
        if (x.fac > 0 && sc > bestAx.sc) { bestAx.i = i; bestAx.sc = sc; }
      } else if (x.side === 'allies') {
        alInc += x.val;
        const front = x.adj.some(j => mb.nodes[j].side !== 'allies') ? 1 : 0;
        const sc = x.fac * 2 + front * 10 + x.val;
        if (x.fac > 0 && sc > bestAl.sc) { bestAl.i = i; bestAl.sc = sc; }
      }
    }
    if (axScore > mb.axisStart) {
      const nc = Math.min(1, (Math.round((axScore / mb.axisStart) * 50) - 10) / 100);
      if (nc > mb.usCommit) mb.usCommit = nc;
      if (nc - 0.05 > mb.rusCommit) mb.rusCommit = nc - 0.05;
    }
    const alMult = 0.65 + 0.35 * ((mb.usCommit + mb.rusCommit) * 0.5);
    const addInf = (idx, rpAmt) => {
      if (idx < 0 || rpAmt <= 2) return;
      const units = Math.min(18, rpAmt / 2);
      const t = mb.nodes[idx];
      t.atkP += units * 20; t.defP += units * 30; t.rp += units * 2;
    };
    addInf(bestAx.i, axInc * 0.40);
    addInf(bestAl.i, alInc * alMult * 0.40);
  }

  // Build local frontline focus set (tiles within BFS radius `rad` of `centerIdx`) so rollouts
  // measure the actual contested theater instead of unrelated noise on the other side of the map.
  function aiMiniFocusSet(mb, centerIdx, rad = 2) {
    const dist = new Int8Array(mb.nodes.length);
    dist.fill(-1);
    const q = [centerIdx];
    dist[centerIdx] = 0;
    const set = new Set([centerIdx]);
    for (let h = 0; h < q.length; h++) {
      const u = q[h];
      if (dist[u] >= rad) continue;
      const adj = mb.nodes[u].adj;
      for (let k = 0; k < adj.length; k++) {
        const v = adj[k];
        if (dist[v] === -1) {
          dist[v] = dist[u] + 1;
          q.push(v);
          set.add(v);
        }
      }
    }
    return set;
  }

  // Pick and apply the best immediate mini-board move for `activeSide`, prioritizing `focusSet`!
  function aiMiniGreedyMove(mb, activeSide, allowNeutrals, focusSet = null) {
    let bestS = -1, bestD = -1, bestGain = -99999;
    const base = aiEvalMini(mb, activeSide);
    const tryScope = (useFocus) => {
      for (let i = 0; i < mb.nodes.length; i++) {
        const s = mb.nodes[i];
        if (s.side !== activeSide || s.rp < 4) continue;
        if (useFocus && focusSet && !focusSet.has(i)) continue;
        for (let k = 0; k < s.adj.length; k++) {
          const j = s.adj[k];
          if (useFocus && focusSet && !focusSet.has(j)) continue;
          const d = mb.nodes[j];
          if (d.side === activeSide) continue;
          if (d.side === 'neutral' && (!allowNeutrals || d.val < 3)) continue;
          if (d.rp > 0 && s.atkP * 0.95 < d.defP * 0.42) continue;
          const sim = aiCloneMini(mb);
          aiFastMiniMove(sim, i, j, s.cap ? 0.65 : 0.85);
          const g = aiEvalMini(sim, activeSide) - base;
          if (g > bestGain) { bestGain = g; bestS = i; bestD = j; }
        }
      }
    };
    if (focusSet) tryScope(true);
    if (bestS < 0) tryScope(false);
    if (bestS >= 0 && bestGain > 0.2) {
      aiFastMiniMove(mb, bestS, bestD, mb.nodes[bestS].cap ? 0.65 : 0.85);
      return true;
    }
    return false;
  }

  // Alternating N-ply frontline-focused rollout: plies 2..maxPlies (1 / 5 / 10 / 15-ply)
  // Vision radius & multi-front branching scale naturally with maxPlies; averages the final
  // balanced (my, enemy) pair to eliminate odd/even horizon oscillation!
  function aiRolloutNPly(mb, mySide, maxPlies, focusIdx, deadlineMs) {
    if (maxPlies <= 1) return aiEvalMini(mb, mySide);
    const enSide = mySide === 'axis' ? 'allies' : 'axis';
    const sim = aiCloneMini(mb);
    const rad = maxPlies >= 10 ? 3 : 2;
    const focusSet = (focusIdx !== undefined && focusIdx >= 0) ? aiMiniFocusSet(sim, focusIdx, rad) : null;
    let compounded = 0;
    let prevVal = aiEvalMini(sim, mySide);
    let curVal = prevVal;
    for (let p = 2; p <= maxPlies; p++) {
      if (Date.now() > deadlineMs) break;
      const active = (p % 2 === 0) ? enSide : mySide;
      aiMiniGreedyMove(sim, active, active === 'axis', focusSet);
      if (p % 2 === 0 && compounded < 2) { aiMiniCompoundIncome(sim); compounded++; }
      prevVal = curVal;
      curVal = aiEvalMini(sim, mySide);
      if (curVal >= 999 || curVal <= -999) return curVal;
    }
    return (prevVal + curVal) * 0.5;
  }

  // Decision-tree & N-ply rollout land planner (ALL levels share exact same logic; ONLY searchPlies / mcTrials / beamWidth differ!)
  function aiPlanLandDecisionTree(nid, cfg, adj, logs) {
    const n = state.nations[nid];
    const mySide = n.side;
    const deadlineMs = Date.now() + 450;
    const frontDist = aiBuildBfs(
      t => t.kind === 'land' && (isHostile(nid, t.nation) || (sideOf(t.nation) === 'neutral' && canAttackNeutral(nid) && t.value >= cfg.neutralMinVal)),
      t => t.kind === 'land'
    );

    const getMovable = (t) => {
      const land = t.units.filter(u => u.nation === nid && UNITS[u.code].cls === 'land' && u.move >= 1 && u.count > 0);
      if (!land.length) return [];
      const threat = aiTileThreat(t, nid);
      const isOwnedHub = (t.nation === nid && (t.capital || t.factories >= 6));
      const minKeep = isOwnedHub
        ? Math.max(2, Math.min(4, Math.ceil((threat / 55) * cfg.garrisonScale)))
        : (t.nation === nid && threat > 60 ? 1 : 0);
      const out = land.map(u => ({ ...u }));
      const inf = out.find(u => u.code === 'INF');
      if (inf && minKeep > 0) inf.count -= Math.min(inf.count, minKeep);
      return out.filter(u => u.count > 0);
    };

    const maxActions = 18;
    const preTrials = Math.max(4, Math.min(8, cfg.mcTrials));
    const attemptCount = {};

    for (let step = 0; step < maxActions; step++) {
      const srcTiles = state.tiles.filter(t => t.kind === 'land' && (attemptCount[t.code] || 0) < 2);
      const movableMap = {};
      const threatCache = {};
      srcTiles.forEach(t => {
        const m = getMovable(t);
        if (m.length) {
          movableMap[t.code] = m;
          threatCache[t.code] = aiTileThreat(t, nid);
        }
      });
      const srcCodes = Object.keys(movableMap);
      if (!srcCodes.length) break;

      const candidates = [];
      const targetSet = new Set();
      srcCodes.forEach(sc => {
        const src = tileByCode[sc];
        src.adjacent.forEach(ac => {
          const dst = tileByCode[ac];
          if (!dst || dst.kind !== 'land') return;
          if (isHostile(nid, dst.nation)) targetSet.add(dst.code);
          else if (sideOf(dst.nation) === 'neutral' && canAttackNeutral(nid) && dst.value >= cfg.neutralMinVal) targetSet.add(dst.code);
          else if (sideOf(dst.nation) === sideOf(nid) && (dst.capital || dst.factories >= 3)) targetSet.add(dst.code);
        });
      });

      targetSet.forEach(tc => {
        const dst = tileByCode[tc];
        const adjSrcs = dst.adjacent
          .filter(sc => movableMap[sc])
          .map(sc => ({ code: sc, tile: tileByCode[sc], units: movableMap[sc] }));
        if (!adjSrcs.length) return;

        const isNeu = sideOf(dst.nation) === 'neutral';
        const isHost = isHostile(nid, dst.nation);
        const rw = aiRuleWeight(nid, dst.name);

        if (isHost || isNeu) {
          const defGroups = isNeu ? neutralUnitsOf(dst, nid) : enemyUnitsOf(dst, nid);
          const totDefRP = Math.max(1, defGroups.reduce((a, u) => a + aiUnitValueRP(u), 0));
          const terrGain = dst.value * 5.2 + dst.factories * 4.5 + (dst.capital ? 7.0 : 0)
            + (nid === 'GER' && dst.code === 'FRA' && dst.nation === 'FRA' && !state.vichyFrance ? 18.0 : 0);

          const bundles = adjSrcs.map(s => [s]);
          if (cfg.useCoord && adjSrcs.length >= 2) {
            const sorted = [...adjSrcs].sort((a, b) => aiExpectedPower(b.units, true) - aiExpectedPower(a.units, true));
            bundles.push(sorted.slice(0, Math.min(3, sorted.length)));
            if (sorted.length >= 2) bundles.push([sorted[1], sorted[0]]);
          }

          bundles.forEach(bundle => {
            const sim = aiSimMultiStackEV(nid, bundle, dst, defGroups, preTrials, isNeu);
            const progFrac = defGroups.length > 0 ? Math.min(1, sim.defLossRP / totDefRP) : 1;
            const winOrProg = Math.max(sim.winProb, progFrac * 0.78);
            if (isNeu && (sim.winProb < 0.70 || sim.evRP < -0.5)) return;
            if (defGroups.length > 0 && sim.winProb < 0.55 && sim.evRP < -1.0) return;

            let ev = winOrProg * terrGain + sim.evRP * 1.8 + (defGroups.length === 0 ? 18 : 0);
            const hasBlitzArm = bundle.some(b => b.units.some(u => u.code === 'ARM' && u.move >= 2));
            if (hasBlitzArm && sim.winProb >= 0.75) ev += 8;
            ev = (ev + rw.add * 0.25) * Math.max(0.35, Math.min(2.5, rw.mult));
            if (bundle.length > 1) ev -= (bundle.length - 1) * 0.5;
            if (ev > 0.5) {
              candidates.push({ kind: 'attack', dst, bundle, ev, isNeu, defGroups, terrGain, rw, hasBlitzArm });
            }
          });
        } else {
          const thr = aiTileThreat(dst, nid);
          const curDef = aiExpectedPower(dst.units.filter(u => sideOf(u.nation) === sideOf(nid) && UNITS[u.code].cls === 'land'), false);
          if (thr > curDef * 1.15 && thr > 50) {
            adjSrcs.forEach(s => {
              if ((threatCache[s.code] || 0) > thr * 0.85) return;
              const gain = (dst.value * 1.5 + dst.factories * 1.8) * Math.min(1, aiExpectedPower(s.units, false) / Math.max(1, thr));
              if (gain > 4.0) candidates.push({ kind: 'reinforce', dst, bundle: [s], ev: gain });
            });
          }
        }
      });

      if (!candidates.length) break;
      candidates.sort((a, b) => b.ev - a.ev);

      // Stage 2: refine top `beamWidth` candidates using full MC + N-ply alternating mini-board rollout!
      const beamPool = candidates.slice(0, Math.max(1, cfg.beamWidth));
      const baseMini = (cfg.searchPlies > 1 && Date.now() < deadlineMs) ? aiMakeMiniBoard(nid) : null;
      const baseRoll = baseMini ? aiEvalMini(baseMini, mySide) : 0;

      beamPool.forEach(c => {
        if (c.kind !== 'attack') return;
        const sim = aiSimMultiStackEV(nid, c.bundle, c.dst, c.defGroups, cfg.mcTrials, c.isNeu);
        const totDefRP = Math.max(1, c.defGroups.reduce((a, u) => a + aiUnitValueRP(u), 0));
        const progFrac = c.defGroups.length > 0 ? Math.min(1, sim.defLossRP / totDefRP) : 1;
        const winOrProg = Math.max(sim.winProb, progFrac * 0.78);
        let refined = winOrProg * c.terrGain + sim.evRP * 1.8 + (c.defGroups.length === 0 ? 18 : 0);
        if (c.hasBlitzArm && sim.winProb >= 0.75) refined += 8;

        // Add genuine local-front N-ply rollout delta (compounds income, commitment, replies, and follow-ups!)
        if (baseMini && cfg.searchPlies > 1 && Date.now() < deadlineMs) {
          const mb = aiCloneMini(baseMini);
          const di = mb.idxByCode[c.dst.code];
          if (di !== undefined) {
            c.bundle.forEach(b => {
              const si = mb.idxByCode[b.code];
              if (si !== undefined) aiFastMiniMove(mb, si, di, b.tile.cap ? 0.65 : 0.85);
            });
            const rollDelta = aiRolloutNPly(mb, mySide, cfg.searchPlies, di, deadlineMs) - baseRoll;
            // Refine exact MC eval with local-front N-ply rollout delta (keeps MC accuracy intact!)
            refined = refined * 0.65 + rollDelta * 0.85;
          }
        }

        refined = (refined + c.rw.add * 0.25) * Math.max(0.35, Math.min(2.5, c.rw.mult));
        if (c.bundle.length > 1) refined -= (c.bundle.length - 1) * 0.5;
        c.ev = refined;
      });
      beamPool.sort((a, b) => b.ev - a.ev);
      const chosen = beamPool[0];
      if (!chosen || chosen.ev <= 0.5) break;

      const prevOwner = chosen.dst.nation;
      chosen.bundle.forEach(b => {
        const src = b.tile;
        const mUnits = getMovable(src);
        if (!mUnits.length) return;
        attemptCount[src.code] = (attemptCount[src.code] || 0) + 1;
        aiSetOnlyActive(src, nid, () => false);
        const keepMap = {};
        mUnits.forEach(m => { keepMap[m.uid] = m.count; });
        src.units.slice().forEach(u => {
          if (u.nation !== nid || !keepMap[u.uid]) return;
          const sendCnt = Math.min(u.count, keepMap[u.uid]);
          if (sendCnt <= 0) return;
          if (sendCnt < u.count) {
            mergeUnit(src, { nation: nid, code: u.code, count: u.count - sendCnt, move: u.move, active: false, bombed: false });
            u.count = sendCnt;
          }
          u.active = true;
        });
        const hadEnemy = enemyUnitsOf(chosen.dst, nid).length > 0 || sideOf(chosen.dst.nation) === 'neutral';
        if (chosen.kind === 'attack' && hadEnemy) logs.push(`${adj} forces attack ${chosen.dst.name}!`);
        executeMove(src.code, chosen.dst.code);
      });
      if (chosen.kind === 'attack' && chosen.dst.nation === nid && prevOwner !== nid) {
        logs.push(`${adj} forces have conquered ${chosen.dst.name}!`);
      }
    }

    // Rear-line BFS marching for remaining unused inland stacks
    state.tiles.filter(t => t.kind === 'land' && !(attemptCount[t.code] > 0)).forEach(src => {
      const mUnits = getMovable(src);
      if (!mUnits.length) return;
      const curD = frontDist[src.code];
      if (curD === undefined || curD <= 1) return;
      const next = src.adjacent
        .map(c => tileByCode[c])
        .filter(d => d && d.kind === 'land' && sideOf(d.nation) === sideOf(nid) && (frontDist[d.code] ?? 99) < curD)
        .sort((a, b) => (frontDist[a.code] ?? 99) - (frontDist[b.code] ?? 99) || aiTileThreat(b, nid) - aiTileThreat(a, nid))[0];
      if (next) {
        aiSetOnlyActive(src, nid, () => false);
        const keepMap = {};
        mUnits.forEach(m => { keepMap[m.uid] = m.count; });
        src.units.slice().forEach(u => {
          if (u.nation !== nid || !keepMap[u.uid]) return;
          const sendCnt = Math.min(u.count, keepMap[u.uid]);
          if (sendCnt < u.count) {
            mergeUnit(src, { nation: nid, code: u.code, count: u.count - sendCnt, move: u.move, active: false, bombed: false });
            u.count = sendCnt;
          }
          u.active = true;
        });
        executeMove(src.code, next.code);
      }
    });
  }

  function aiDoLandOps(nid, cfg, adj, logs) {
    if (cfg.lookahead >= 1) {
      aiPlanLandDecisionTree(nid, cfg, adj, logs);
      return;
    }
    const n = state.nations[nid];
    const randAmp = (n.side === 'axis' ? (state.axisRandom ?? 5) : (state.alliedRandom ?? 5)) * 2 + cfg.extraNoise;
    const frontDist = aiBuildBfs(
      t => t.kind === 'land' && (isHostile(nid, t.nation) || (sideOf(t.nation) === 'neutral' && canAttackNeutral(nid) && t.value >= cfg.neutralMinVal)),
      t => t.kind === 'land'
    );

    state.tiles.filter(t => t.kind === 'land').forEach(src => {
      const land = src.units.filter(u => u.nation === nid && UNITS[u.code].cls === 'land' && u.move >= 1 && u.count > 0);
      if (!land.length) return;
      const threat = aiTileThreat(src, nid);
      const isOwnedHub = (src.nation === nid && (src.capital || src.factories >= 6));
      const minKeep = isOwnedHub ? Math.max(2, Math.min(4, Math.ceil((threat / 30) * cfg.garrisonScale))) : (src.nation === nid && threat > 0 ? 1 : 0);

      let bestDst = null, bestW = -99999;
      const myTotalP = aiExpectedPower(land, true);

      src.adjacent.forEach(ac => {
        const dst = tileByCode[ac];
        if (!dst || dst.kind !== 'land') return;
        const isNeu = sideOf(dst.nation) === 'neutral';
        if (isNeu && (!canAttackNeutral(nid) || dst.value < cfg.neutralMinVal)) return;
        const rw = aiRuleWeight(nid, dst.name);
        let w = dst.value * 12 + (Math.random() - 0.5) * randAmp;

        if (isHostile(nid, dst.nation)) {
          const enemies = enemyUnitsOf(dst, nid);
          const enP = aiExpectedPower(enemies, false, land);
          if (enemies.length === 0) w += 220 + dst.factories * 8;
          else if (myTotalP >= enP * cfg.landAtkRatio) w += 95 + (myTotalP - enP) * 0.4 + dst.factories * 5;
          else w -= 160;
        } else if (isNeu) {
          const enP = aiExpectedPower(neutralUnitsOf(dst, nid), false, land);
          if (myTotalP >= enP * (cfg.landAtkRatio + 0.05)) w += 85 + dst.value * 10;
          else w -= 150;
        } else if (cfg.useRearMarch && sideOf(dst.nation) === sideOf(nid)) {
          // March rear armies toward the active front along BFS shortest path!
          const curD = frontDist[src.code];
          const nxtD = frontDist[dst.code];
          if (curD !== undefined && curD > 1 && nxtD !== undefined && nxtD < curD) {
            w += 40 + (curD - nxtD) * 20;
          } else {
            w = -40;
          }
        } else {
          w = -40;
        }
        w = (w + rw.add) * rw.mult;
        if (w > bestW) { bestW = w; bestDst = dst; }
      });

      if (bestDst && bestW > 20) {
        const hadEnemy = enemyUnitsOf(bestDst, nid).length > 0 || sideOf(bestDst.nation) === 'neutral';
        const prevOwner = bestDst.nation;
        aiSetOnlyActive(src, nid, u => UNITS[u.code].cls === 'land' && u.move >= 1);
        // Keep scaled garrison on capitals / threatened factories
        if (minKeep > 0) {
          const inf = src.units.find(u => u.nation === nid && u.code === 'INF' && u.active);
          if (inf) {
            if (inf.count <= minKeep && land.length === 1) return;
            if (inf.count > minKeep) {
              mergeUnit(src, { nation: nid, code: 'INF', count: minKeep, move: inf.move, active: false, bombed: false });
              inf.count -= minKeep;
            }
          }
        }
        if (hadEnemy) logs.push(`${adj} forces attack ${bestDst.name}!`);
        executeMove(src.code, bestDst.code);
        if (bestDst.nation === nid && prevOwner !== nid) {
          logs.push(`${adj} forces have conquered ${bestDst.name}!`);
        }
      }
    });
  }

  function aiDoNavalOps(nid, cfg, adj, logs) {
    const n = state.nations[nid];
    const randAmp = (n.side === 'axis' ? (state.axisRandom ?? 5) : (state.alliedRandom ?? 5)) * 2 + cfg.extraNoise;
    const enemyPortDist = aiBuildBfs(
      t => t.kind === 'sea' && t.adjacent.some(ac => {
        const l = tileByCode[ac];
        return l && l.kind === 'land' && isHostile(nid, l.nation) && l.port === t.code;
      }),
      t => t.kind === 'sea'
    );

    // 1. Submarines blockade enemy ports along sea BFS (respects stealth!)
    if (cfg.useSubBlockade) {
      state.tiles.filter(t => t.kind === 'sea').forEach(src => {
        const subs = src.units.filter(u => u.nation === nid && u.code === 'SUB' && u.move >= 1 && u.count > 0);
        if (!subs.length) return;
        const curD = enemyPortDist[src.code];
        if (curD === undefined || curD === 0) return;
        const next = src.adjacent
          .map(c => tileByCode[c])
          .filter(d => d && d.kind === 'sea' && visibleEnemyUnitsOf(d, nid).length === 0 && (enemyPortDist[d.code] ?? 99) < curD)
          .sort((a, b) => (enemyPortDist[a.code] ?? 99) - (enemyPortDist[b.code] ?? 99))[0];
        if (next) {
          aiSetOnlyActive(src, nid, u => u.code === 'SUB' && u.move >= 1);
          executeMove(src.code, next.code);
        }
      });
    }

    // 2. Combat fleets hunt visible weak enemy fleets (strictly obeys Stealth Submarines!)
    state.tiles.filter(t => t.kind === 'sea').forEach(src => {
      const sea = src.units.filter(u => u.nation === nid && UNITS[u.code].cls === 'sea' && u.move >= 1 && u.count > 0);
      if (!sea.length) return;
      const myP = aiExpectedPower(sea, true);
      let target = null, bestScore = -9999;
      src.adjacent.forEach(ac => {
        const dst = tileByCode[ac];
        if (!dst || dst.kind !== 'sea') return;
        const enemies = visibleEnemyUnitsOf(dst, nid);
        if (!enemies.length) return;
        if (cfg.mcTrials > 0) {
          const sim = aiSimBattleEV(nid, sea, enemies, dst, {}, Math.min(20, cfg.mcTrials));
          let sc = sim.evRP * 1.4 + sim.winProb * 6;
          // Prioritize sinking enemy BTLs actively bombarding large friendly coastal stacks!
          const enBtls = enemies.reduce((s, u) => s + (u.code === 'BTL' ? u.count : 0), 0);
          if (enBtls > 0) {
            const maxFriendlyCoast = dst.adjacent.reduce((mx, c) => {
              const lt = tileByCode[c];
              if (!lt || lt.kind !== 'land' || sideOf(lt.nation) !== sideOf(nid)) return mx;
              const lc = lt.units.reduce((s, u) => s + (sideOf(u.nation) === sideOf(nid) && UNITS[u.code].cls === 'land' ? u.count : 0), 0);
              return Math.max(mx, lc);
            }, 0);
            if (maxFriendlyCoast >= 6) sc += Math.min(18, enBtls * maxFriendlyCoast * 0.22);
          }
          // Deeper levels prioritize sea control adjacent to valuable enemy coasts/ports
          if (cfg.searchPlies > 1) {
            const coastVal = dst.adjacent.reduce((sum, c) => {
              const l = tileByCode[c];
              return sum + (l && l.kind === 'land' && isHostile(nid, l.nation) ? l.value : 0);
            }, 0);
            sc += coastVal * 0.35 * (cfg.searchPlies / 10);
          }
          if (sc > bestScore && (sim.winProb >= 0.45 || sim.evRP > 2.0)) { bestScore = sc; target = dst; }
        } else {
          const enP = aiExpectedPower(enemies, false, sea);
          const sc = (myP - enP * 0.9) + (Math.random() - 0.5) * randAmp;
          if (sc > bestScore && myP >= enP * cfg.navalRatio) { bestScore = sc; target = dst; }
        }
      });
      if (target) {
        aiSetOnlyActive(src, nid, u => UNITS[u.code].cls === 'sea' && u.move >= 1);
        logs.push(`${adj} fleet engages enemy fleet near ${nearLandName(target)}!`);
        executeMove(src.code, target.code);
      } else if (cfg.useRearMarch && landWeight(src, nid) === 0) {
        // Advance idle warships toward enemy ports
        const curD = enemyPortDist[src.code];
        if (curD !== undefined && curD > 1) {
          const next = src.adjacent
            .map(c => tileByCode[c])
            .filter(d => d && d.kind === 'sea' && visibleEnemyUnitsOf(d, nid).length === 0 && (enemyPortDist[d.code] ?? 99) < curD)
            .sort((a, b) => (enemyPortDist[a.code] ?? 99) - (enemyPortDist[b.code] ?? 99))[0];
          if (next) {
            aiSetOnlyActive(src, nid, u => UNITS[u.code].cls === 'sea' && u.move >= 1 && u.code !== 'TRN');
            executeMove(src.code, next.code);
          }
        }
      }
    });
  }

  function runAI(nid) {
    const n = state.nations[nid];
    const adj = NATION_ADJ[nid] || n.name;
    const cfg = aiCfg();
    aiLog = [];
    const prevSilent = aiSilent;
    aiSilent = true;
    try {
      // Combined-arms WinWar II order: Economy -> Bombard -> Air Strikes (soften!) -> Land & Amphib -> Naval -> Air Rescue
      aiDoEconomy(nid, cfg);
      aiDoBombard(nid, cfg, adj, aiLog);
      aiDoAirOps(nid, cfg, adj, aiLog);
      aiDoTransportOps(nid, cfg, adj, aiLog);
      aiDoLandOps(nid, cfg, adj, aiLog);
      aiDoNavalOps(nid, cfg, adj, aiLog);
      aiRescueUnbasedAir(nid);
      if (!state.lastAiWinRate) state.lastAiWinRate = {};
      state.lastAiWinRate[nid] = aiEvalWinRate(nid, n.side);
    } finally {
      aiSilent = prevSilent;
    }
    return aiLog;
  }

  // --- Board DOM Build & Render ---
  function buildBoardDOM() {
    const board = document.getElementById('board');
    board.innerHTML = '';
    zoneEls = {};
    zoneCloneEls = {};
    // Build primary world (copy 0) and seamless Pacific wrap copy (copy 1 at +boardWidth)
    for (let copy = 0; copy < 2; copy++) {
      const ox = copy * D.boardWidth;
      const cloneCls = copy === 1 ? ' wrap-clone' : '';
      // Authentic Delphi TShape clOlive fill rectangles (Central Asia interior & Caspian gap)
      [
        { x: 1824, y: 192, w: 409, h: 449 },
        { x: 1680, y: 608, w: 33,  h: 25  },
      ].forEach(r => {
        const sh = document.createElement('div');
        if (copy === 1) sh.className = 'wrap-clone';
        sh.style.cssText = `position:absolute;left:${r.x + ox}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;background:#808000;pointer-events:none;`;
        board.appendChild(sh);
      });
      D.images.forEach(im => {
        const el = document.createElement('img');
        el.className = 'continent' + cloneCls;
        el.draggable = false;
        el.src = im.src;
        el.style.left = (im.x + ox) + 'px';
        el.style.top = im.y + 'px';
        el.style.width = im.w + 'px';
        el.style.height = im.h + 'px';
        board.appendChild(el);
      });
      state.tiles.forEach(t => {
        const el = document.createElement('div');
        el.className = `zone ${t.kind}` + (t.capital ? ' capital-zone' : '') + cloneCls;
        el.style.left = (t.x + ox) + 'px';
        el.style.top = t.y + 'px';
        el.style.width = t.w + 'px';
        el.style.height = t.h + 'px';
        el.dataset.code = t.code;
        el.addEventListener('click', (e) => {
          e.stopPropagation();
          if (dragState.moved) { dragState.moved = false; return; }
          onZoneClick(t.code);
        });
        el.addEventListener('dblclick', (e) => {
          e.stopPropagation();
          showUnitListModal(t.code);
        });
        board.appendChild(el);
        if (copy === 0) zoneEls[t.code] = el;
        else zoneCloneEls[t.code] = el;
      });
    }
  }

  function spriteFor(nationId, code, forceSide = null) {
    let pfx = forceSide || 'neutral';
    if (!forceSide) {
      const sd = sideOf(nationId);
      if (sd === 'allies') pfx = 'allies';
      else if (sd === 'axis') pfx = 'axis';
      else pfx = 'neutral';
    }
    return `assets/u_${pfx}_${code}.png`;
  }

  function renderMinimap() {
    const mc = document.getElementById('minimap-canvas');
    if (!mc) return;
    const mctx = mc.getContext('2d');
    mctx.fillStyle = '#000080';
    mctx.fillRect(0, 0, mc.width, mc.height);
    const sx = mc.width / D.boardWidth, sy = mc.height / D.boardHeight;
    // Draw olive land regions
    mctx.fillStyle = '#808000';
    D.tiles.forEach(t => {
      if (t.kind !== 'land') return;
      mctx.fillRect(t.x * sx, t.y * sy, Math.max(2, t.w * sx), Math.max(2, t.h * sy));
    });
    // Draw current viewport box (wraps cleanly across Pacific seam)
    const sc = document.getElementById('map-scroll');
    const worldX = ((sc.scrollLeft / zoom) % D.boardWidth + D.boardWidth) % D.boardWidth;
    const vx = worldX * sx;
    const vy = (sc.scrollTop / zoom) * sy;
    const vw = Math.min(mc.width, (sc.clientWidth / zoom) * sx);
    const vh = Math.min(mc.height - vy, (sc.clientHeight / zoom) * sy);
    mctx.strokeStyle = '#ffffff';
    mctx.lineWidth = 1;
    if (vx + vw <= mc.width) {
      mctx.strokeRect(vx, vy, vw, vh);
    } else {
      const w1 = mc.width - vx;
      mctx.strokeRect(vx, vy, w1, vh);
      mctx.strokeRect(0, vy, vw - w1, vh);
    }
  }

  // Compute the largest non-overlapping open-water strip inside a sea zone that encloses land islands (cached!)
  function computeSeaSafeRect(sea) {
    if (Object.prototype.hasOwnProperty.call(seaSafeRectCache, sea.code)) return seaSafeRectCache[sea.code];
    const landOverlaps = state.tiles.filter(l => {
      if (l.kind !== 'land') return false;
      return sea.x < l.x + l.w && sea.x + sea.w > l.x && sea.y < l.y + l.h && sea.y + sea.h > l.y;
    });
    if (!landOverlaps.length) { seaSafeRectCache[sea.code] = null; return null; }
    // Build candidate free strips relative to sea (top, bottom, left, right around the union bbox)
    const ux1 = Math.max(sea.x, Math.min(...landOverlaps.map(l => l.x)));
    const uy1 = Math.max(sea.y, Math.min(...landOverlaps.map(l => l.y)));
    const ux2 = Math.min(sea.x + sea.w, Math.max(...landOverlaps.map(l => l.x + l.w)));
    const uy2 = Math.min(sea.y + sea.h, Math.max(...landOverlaps.map(l => l.y + l.h)));
    const cands = [
      { top: 12, left: 2, w: sea.w - 6, h: uy1 - sea.y - 14 },                      // above island
      { top: uy2 - sea.y + 2, left: 2, w: sea.w - 6, h: (sea.y + sea.h) - uy2 - 6 }, // below island
      { top: 12, left: 2, w: ux1 - sea.x - 6, h: sea.h - 14 },                       // left of island
      { top: 12, left: ux2 - sea.x + 2, w: (sea.x + sea.w) - ux2 - 6, h: sea.h - 14 }, // right of island
    ].filter(r => r.w >= 40 && r.h >= 34);
    if (!cands.length) { seaSafeRectCache[sea.code] = null; return null; }
    cands.sort((a, b) => (b.w * b.h) - (a.w * a.h));
    seaSafeRectCache[sea.code] = cands[0];
    return cands[0];
  }

  function renderBoard() {
    const nid = curNationId();
    const sel = selectedCode ? tileByCode[selectedCode] : null;
    const selActive = sel ? unitsOf(sel, nid, true) : [];
    const selPortCode = (sel && sel.kind === 'land' && sel.port) ? sel.port : null;

    state.tiles.forEach(t => {
      const el = zoneEls[t.code];
      if (!el) return;
      const cloneEl = zoneCloneEls[t.code];
      const targets = cloneEl ? [el, cloneEl] : [el];
      const isSel = selectedCode === t.code;
      let adjCls = '';
      if (sel && sel.code !== t.code && sel.adjacent.includes(t.code) && !aiBusy) {
        if (actionMode === 'bombard' && t.kind === 'land' && enemyUnitsOf(t, nid).some(u => UNITS[u.code].cls === 'land')) {
          adjCls = 'adj-bombard';
        } else if (selActive.length > 0 && canMove(sel, t, selActive, nid).ok) {
          if (visibleEnemyUnitsOf(t, nid).length > 0) {
            adjCls = 'adj-attack';
          } else if (t.kind === 'land' && sideOf(t.nation) === 'neutral') {
            if (canAttackNeutral(nid)) adjCls = 'adj-attack';
          } else {
            adjCls = 'adj-move';
          }
        }
      }
      targets.forEach(z => {
        z.classList.toggle('selected', isSel);
        z.classList.remove('adj-move', 'adj-attack', 'adj-bombard');
        if (adjCls) z.classList.add(adjCls);
      });

      // Row 3: Current player's ACTIVE units (green sprites + white count box BELOW icon!)
      const orderIdx = c => UNIT_ORDER.indexOf(c);
      const aggSelf = {};
      let minMv = null;
      t.units.forEach(u => {
        if (u.count <= 0 || u.nation !== nid || !u.active) return;
        if (!aggSelf[u.code]) aggSelf[u.code] = { code: u.code, count: 0 };
        aggSelf[u.code].count += u.count;
        if (minMv === null || u.move < minMv) minMv = u.move;
      });
      const selfList = Object.values(aggSelf).sort((a, b) => orderIdx(a.code) - orderIdx(b.code));

      let html = '';
      if (t.kind === 'land') {
        // Verified in winwar2.exe seg2:0x2aee (current player's own zones paint black)
        const tabCls = t.nation === nid ? 'self' : sideOf(t.nation);
        const mvInline = (selfList.length && minMv !== null) ? `<span class="z-mv-inline">M:${minMv}</span>` : '';
        html += `<div class="z-top"><span class="z-name-tab ${tabCls}">${t.capital ? '★ ' : ''}${t.name}</span><span style="display:flex;gap:1px;flex-shrink:0;">${mvInline}<span class="z-val-box">${t.value}</span></span></div>`;
      } else {
        html += `<div class="z-sea-tag">${t.code}</div>`;
      }

      // Row 1: Facilities (Factory / AA Gun / Air Strip — separate white count box BELOW icon!)
      let body = '';
      if (t.kind === 'land' && (t.factories > 0 || t.aaGuns > 0 || t.airStrips > 0)) {
        let infra = '';
        if (t.factories > 0) {
          const ic = t.unitsBuilt >= t.factories ? 'imFactoryUsed.png' : 'imFactory.png';
          infra += `<div class="icon-stack"><img class="ic-infra" src="assets/${ic}" /><span class="cnt-box infra">${t.factories}</span></div>`;
        }
        if (t.aaGuns > 0) {
          infra += `<div class="icon-stack"><img class="ic-infra" src="assets/imAAGun.png" /><span class="cnt-box infra">${t.aaGuns}</span></div>`;
        }
        if (t.airStrips > 0) {
          infra += `<div class="icon-stack"><img class="ic-infra" src="assets/imAirStrips.png" /><span class="cnt-box infra">${t.airStrips}</span></div>`;
        }
        body += `<div class="z-row">${infra}</div>`;
      }

      // Row 2: All visible units in zone by side color (enemy SUBs hidden if stealthSubs ON!)
      const aggAll = {};
      t.units.forEach(u => {
        if (u.count <= 0 || !isUnitVisibleTo(u, nid)) return;
        const sd = sideOf(u.nation);
        const k = `${sd}_${u.code}`;
        if (!aggAll[k]) aggAll[k] = { side: sd, code: u.code, count: 0 };
        aggAll[k].count += u.count;
      });
      const allList = Object.values(aggAll).sort((a, b) => orderIdx(a.code) - orderIdx(b.code));
      if (allList.length) {
        const row2 = allList.map(g =>
          `<div class="icon-stack" title="${g.side.toUpperCase()} ${UNITS[g.code].name}: ${g.count}"><img class="ic-unit" src="${spriteFor(null, g.code, g.side)}" /><span class="cnt-box ${g.side}">${g.count}</span></div>`
        ).join('');
        body += `<div class="z-row">${row2}</div>`;
      }

      if (selfList.length) {
        const row3 = selfList.map(g =>
          `<div class="icon-stack" title="Active ${UNITS[g.code].name}: ${g.count}"><img class="ic-unit" src="${spriteFor(null, g.code, 'self')}" /><span class="cnt-box self">${g.count}</span></div>`
        ).join('');
        body += `<div class="z-row">${row3}</div>`;
      }

      if (body) {
        const safe = (t.kind === 'sea') ? computeSeaSafeRect(t) : null;
        if (safe) {
          html += `<div class="z-body" style="position:absolute;left:${safe.left}px;top:${safe.top}px;width:${safe.w}px;max-height:${safe.h}px;padding:0 1px;overflow:hidden;">${body}</div>`;
        } else {
          html += `<div class="z-body">${body}</div>`;
        }
      }
      if (t.kind === 'sea' && selfList.length && minMv !== null) {
        html += `<div class="z-mv">M:${minMv}</div>`;
      }
      if (selPortCode === t.code) {
        html += `<img class="z-anchor" src="assets/imAnchor.png" alt="Port" />`;
      }
      targets.forEach(z => {
        if (z._lastHtml !== html) { z.innerHTML = html; z._lastHtml = html; }
      });
    });

    document.getElementById('map-scroll').classList.toggle('moving-mode', !!actionMode || selActive.length > 0);
    renderMinimap();
  }

  function renderBar() {
    const n = curNation();
    document.getElementById('flag-player').src = n.flag;
    document.getElementById('lbl-player').textContent = n.name;
    document.getElementById('lbl-player').style.color = n.side === 'axis' ? '#800000' : '#000080';
    document.getElementById('lbl-rp-num').textContent = Math.round(n.resources);
    // Verified in winwar2.exe seg6:0x28a7 (gauge = remaining % of start-of-turn resources)
    const startRes = n.turnStartResources || (n.lastProd ? n.lastProd.total : n.resources);
    const pct = startRes > 0 ? Math.max(0, Math.min(100, Math.round((n.resources / startRes) * 100))) : 0;
    const gf = document.getElementById('gauge-fill');
    gf.style.width = pct + '%';
    gf.style.background = n.side === 'axis' ? '#800000' : '#000080';
    document.getElementById('gauge-text').textContent = `${pct}%`;

    const ax = axisScore();
    document.getElementById('sb-score').textContent = `Turn ${state.turn} · Axis: ${ax} (Win≥120 / Lose≤40)`;
    document.getElementById('sb-msg').textContent = state.msg;

    const sel = selectedCode ? tileByCode[selectedCode] : null;
    if (sel) {
      const zn = sel.kind === 'land' ? state.nations[sel.nation] : n;
      document.getElementById('flag-zone').src = sel.kind === 'land' ? zn.flag : 'assets/imAnchor.png';
      document.getElementById('lbl-zone').textContent = sel.kind === 'land' ? sel.name : `Sea ${sel.code}`;
    } else {
      document.getElementById('lbl-zone').textContent = 'No zone';
    }

    const act = sel ? unitsOf(sel, n.id, true) : [];
    const res = sel ? sel.units.filter(u => u.nation === n.id && !u.active) : [];
    const canOwn = sel && sel.kind === 'land' && sel.nation === n.id && !aiBusy && !state.winner;

    document.getElementById('btn-build-units').disabled = !canOwn || sel.factories <= 0 || sel.unitsBuilt >= sel.factories;
    document.getElementById('btn-build-fac').disabled = !canOwn || n.resources < 8;
    document.getElementById('btn-build-aa').disabled = !canOwn || n.resources < 4;
    document.getElementById('btn-build-strip').disabled = !canOwn || n.resources < 4;
    const hasAny = !(sel && (act.length || res.length)) || aiBusy;
    document.getElementById('btn-act-res').disabled = hasAny;
    document.getElementById('btn-swap').disabled = hasAny;
    document.getElementById('btn-act-all').disabled = hasAny;
    document.getElementById('btn-res-all').disabled = hasAny;
    document.getElementById('btn-only-land').disabled = hasAny;
    document.getElementById('btn-only-air').disabled = hasAny;
    document.getElementById('btn-only-sea').disabled = hasAny;
    document.getElementById('btn-res-land').disabled = hasAny;
    document.getElementById('btn-res-air').disabled = hasAny;
    document.getElementById('btn-res-sea').disabled = hasAny;
    document.getElementById('btn-bomb').disabled = !(sel && sel.kind === 'land' && isHostile(n.id, sel.nation) && sel.units.some(u => u.nation === n.id && u.code === 'BOM' && !u.bombed));
    document.getElementById('btn-bombard').disabled = !(sel && sel.kind === 'sea' && sel.units.some(u => u.nation === n.id && u.code === 'BTL' && u.active && !u.bombed && u.count > 0));
    document.getElementById('btn-bombard').classList.toggle('active-mode', actionMode === 'bombard');
    document.getElementById('btn-air-strike').disabled = !(
      sel &&
      act.length > 0 &&
      act.every(u => UNITS[u.code].cls === 'air') &&
      visibleEnemyUnitsOf(sel, n.id).length > 0 &&
      minMove(act) >= 1 &&
      !aiBusy
    );
    document.getElementById('btn-air-strike').classList.remove('active-mode');
    document.getElementById('btn-abomb').disabled = !(n.hasAtomBomb && sel && sel.kind === 'land' && isHostile(n.id, sel.nation) && sel.units.some(u => u.nation === n.id && u.code === 'BOM' && !u.bombed));
    document.getElementById('btn-atom-res').disabled = n.hasAtomBomb || n.resources < 2 || aiBusy;
    document.getElementById('btn-atom-res').title = n.hasAtomBomb ? 'Atomic Bomb READY!' : `Atomic Research (2 RP · ${Math.min(100, Math.round(n.atomicProgress * 10))}%)`;
    document.getElementById('btn-kamikaze').disabled = !(
      n.id === 'JAP' &&
      state.turn >= 4 &&
      sel &&
      sel.kind === 'sea' &&
      visibleEnemyUnitsOf(sel, n.id).length > 0 &&
      act.some(u => u.code === 'FTR' && u.move >= 1) &&
      !aiBusy
    );
    document.getElementById('btn-kamikaze').classList.remove('active-mode');
    document.getElementById('btn-end-turn').disabled = aiBusy || !!state.winner;
    syncAudioUI();
  }

  function renderAll() { renderBoard(); renderBar(); }

  function isWrapActive() {
    const sc = document.getElementById('map-scroll');
    return !!sc && (D.boardWidth * zoom > sc.clientWidth + 4);
  }

  function wrapScrollIfNeeded() {
    if (wrappingScroll || !isWrapActive()) return;
    const sc = document.getElementById('map-scroll');
    const wPx = D.boardWidth * zoom;
    if (sc.scrollLeft <= 2) {
      wrappingScroll = true;
      sc.scrollLeft += wPx;
      if (dragState.active) dragState.sl += wPx;
      wrappingScroll = false;
    } else if (sc.scrollLeft + sc.clientWidth >= 2 * wPx - 2) {
      wrappingScroll = true;
      sc.scrollLeft -= wPx;
      if (dragState.active) dragState.sl -= wPx;
      wrappingScroll = false;
    }
  }

  function setZoom(z) {
    zoom = Math.max(0.3, Math.min(1.5, z));
    const wrapOn = isWrapActive();
    const board = document.getElementById('board');
    if (board) board.classList.toggle('wrap-active', wrapOn);
    const bs = document.getElementById('board-scale');
    bs.style.transform = `scale(${zoom})`;
    bs.style.width = Math.round(D.boardWidth * (wrapOn ? 2 : 1) * zoom) + 'px';
    bs.style.height = Math.round(D.boardHeight * zoom) + 'px';
  }

  function centerOnTile(t) {
    const sc = document.getElementById('map-scroll');
    let cx = (t.x + t.w / 2) * zoom;
    const cy = (t.y + t.h / 2) * zoom;
    const wPx = D.boardWidth * zoom;
    if (isWrapActive() && cx - sc.clientWidth / 2 < 0) cx += wPx;
    sc.scrollLeft = Math.max(0, cx - sc.clientWidth / 2);
    sc.scrollTop = Math.max(0, cy - sc.clientHeight / 2);
  }

  function centerOnCapital(nid) {
    const cap = state.tiles.find(t => t.kind === 'land' && t.nation === nid && t.capital) || state.tiles.find(t => t.kind === 'land' && t.nation === nid);
    if (cap) { selectedCode = cap.code; centerOnTile(cap); }
  }

  function onZoneClick(code) {
    if (aiBusy) return;
    const nid = curNationId();
    const dst = tileByCode[code];
    if (selectedCode && selectedCode !== code) {
      const src = tileByCode[selectedCode];
      if (actionMode === 'bombard') { doShoreBombard(src, dst); return; }
      const act = unitsOf(src, nid, true);
      if (act.length > 0 && src.adjacent.includes(code) && canMove(src, dst, act, nid).ok) {
        executeMove(selectedCode, code);
        return;
      }
    }
    actionMode = null;
    selectedCode = code;
    setMsg(`Selected ${dst.kind === 'land' ? dst.name : 'Sea Zone ' + dst.code}.`);
    renderAll();
  }

  // --- Modals ---
  let modalOnClose = null;
  function openModal(title, content, buttons = [], opts = {}) {
    document.getElementById('modal-title').textContent = title;
    const b = document.getElementById('modal-body');
    const f = document.getElementById('modal-footer');
    b.innerHTML = '';
    if (typeof content === 'string') b.innerHTML = content; else b.appendChild(content);
    f.innerHTML = '';
    buttons.forEach(btn => {
      const el = document.createElement('button');
      el.className = 'win-btn' + (btn.primary ? ' primary' : '');
      el.textContent = btn.label;
      el.onclick = btn.onClick;
      f.appendChild(el);
    });
    b.style.padding = opts.flush ? '0' : '10px';
    f.style.display = buttons.length ? 'flex' : 'none';
    modalOnClose = opts.onClose || null;
    document.getElementById('modal-backdrop').classList.remove('hidden');
  }
  function closeModal(runCallback = true) {
    document.getElementById('modal-backdrop').classList.add('hidden');
    const cb = modalOnClose;
    modalOnClose = null;
    if (runCallback && cb) cb();
  }
  function showConfirm(title, html, onYes) {
    openModal(title, `<div style="max-width:340px;line-height:1.4;">${html}</div>`, [
      { label: 'No', onClick: closeModal },
      { label: 'Yes', primary: true, onClick: () => { closeModal(); onYes(); } },
    ]);
  }

  function showSplash() {
    const hasSave = !!localStorage.getItem(SAVE_KEY);
    let showingCredits = false;
    const el = document.createElement('div');
    el.className = 'splash-wrap';
    const redraw = () => {
      el.innerHTML = `
        <div class="splash-photo-panel">
          ${showingCredits
            ? `<div class="splash-credits">
                <strong style="color:#fff;font-size:16px;">WinWar II 3.07 Credits</strong><br /><br />
                <strong>Design and Programming:</strong><br />Dion Kurczek<br /><br />
                <strong>Support and Assistance:</strong><br />Sybil Kostrzewski<br /><br />
                <strong>MIDI Soundtrack (FINGAL.MID):</strong><br />David G. Baldwin<br /><br />
                <strong>Atomic Blast Photo Courtesy:</strong><br />Jeffrey Slaton<br /><br />
                <hr style="border-color:#555;" />
                <div style="text-align:left;font-size:12px;">
                  <strong>Revision Log (from original exe):</strong><br />
                  • 3.01 (6/28/95): Fixed transport overflow &amp; Madagascar/Solomons adjacency.<br />
                  • 3.02 (7/18/95): Added US code-breaking bonus &amp; improved AI defense.<br />
                  • 3.03 (7/31/95): Added OriginalValue for atomic bombing scoring.<br />
                  • 3.04 (8/1/95): Fixed Solomon Island bug.<br />
                  • 3.05 (8/4/95): Added Auto-Close on computer player screen.<br />
                  • 3.06 (8/9/95): Fixed computer landing air units.<br />
                  • 3.07 (9/23/95): Windows 95 interface enhancements.<br /><br />
                  <strong style="color:#ffff80;">• 3.10 (Web Port) — Patch Notes vs. 3.07:</strong><br />
                  <em>Platform &amp; Media:</em><br />
                  - Standalone HTML5/CSS/JS port (no EXE/DLLs/installer); browser Save/Load + JSON Export/Import.<br />
                  - Original <code>FINGAL.MID</code> rendered to looping MP3 + all 9 original WAV SFX.<br />
                  - Replaced missing <code>WWIIIMAG.ZIP</code> Lite placeholder with 25 Wikimedia Commons archival WWII photos (click photo to toggle historical essay).<br /><br />
                  <em>Controls &amp; UI Upgrades:</em><br />
                  - Mapped <code>QWERT</code> / <code>ASDFG</code> 1-to-1 onto the 2×5 Active/Reserve toolbar grid, plus <code>B</code> for Build Forces.<br />
                  - Active/Reserves modal: click a row in Active to add 1 from Reserves, or click a row in Reserves to add 1 from Active (slider &amp; quick buttons synced).<br />
                  - <code>Esc</code> closes modals or clears selection; <code>Enter</code> confirms; <code>A</code>/<code>R</code> in Build Forces build Active/Reserves.<br />
                  - Added drag-map-to-scroll (default on), mouse-wheel/pinch zoom (<code>0.3×–1.5×</code>), clickable Mini World Map, and seamless horizontal Pacific wrap-around scrolling (interactive 2-copy seam + wrapped minimap viewport).<br />
                  - Added dedicated Shore Bombardment toolbar button with gold target highlight.<br />
                  - Moved land <code>M:X</code> badge inline next to zone value box; isolated sea stacking so sea counts never bleed over islands.<br /><br />
                  <em>Gameplay Changes &amp; Fixes:</em><br />
                  - Optional <strong>Stealth Submarines</strong> rule (selectable in New Game Options): enemy <code>SUB</code>s stay hidden on the map, attack highlights, Unit List, and AI targeting until revealed in battle.<br />
                  - Fixed AI air units ignoring Air Strip/Carrier basing (enforced <code>destroyUnbasedAir</code> after AI turns, AI checks free Air Strip slots when building Fighters, and surviving AI strikers return to base when able).<br />
                  - Blocked building sea units into ports occupied by enemy fleets (human &amp; AI; original <code>TfrmBuild</code> did not check port occupancy).<br />
                  - Fixed bug where allies walking through another ally's conquered neutral/enemy zone stole ownership (matches original v3.07: only enemy/neutral zones are conquerable; liberating an enemy-held ally zone still returns it to the original ally).<br />
                  - Removed two stray 1995 DFM non-touching adjacency edges (<code>sENG↔GER</code> across France and <code>sENG↔sNAF</code> across <code>sSPA</code>) that let Battleships bombard Germany directly from <code>sENG</code>.<br />
                  - Binary-verified naval battle fix (<code>winwar2.exe seg2:0x0d58</code> &amp; <code>0x0b34</code>): embarked <code>INF</code>/<code>ARM</code> aboard Transports are excluded from sea-zone combat (neither fire nor take direct hits) and are only lost if their Transport sinks.<br />
                  - Activate buttons/shortcuts (<code>W/E/R/T</code>) auto-exclude <code>M:0</code> units (left in Reserve) so ready stacks stay movable.<br />
                  - Sailing a Transport (<code>TRN</code>) auto-carries excess embarked <code>INF</code>/<code>ARM</code> instead of stranding them in open sea (preserving land move points).<br />
                  - Sinking a Transport eliminates excess embarked <code>INF</code>/<code>ARM</code>.<br />
                  - Air Strike &amp; Kamikaze stay strictly same-cell, and require &amp; spend <code>1</code> move point (prevents infinite strikes per turn).<br />
                  - Verified vs. 3.07 exe: turn order <code>GER→FRA→IT→RUS→JAP→UK→USA</code>, <code>CanAttackNeutral</code> (Axis/USSR/FFA), factory <code>unitsBuilt++</code> &amp; captured factories unusable same turn (<code>seg2:0x22a0</code>), <code>imAuto</code> auto-reserve on move, <code>gResources</code> remaining RP %, black own-zone tab, Air Strip 1/plane (shared by alliance), Carrier 4 FTR (own nation), Land-vs-Air atk/def halved &amp; land target priority, <code>SUB</code> vs <code>SUB</code> unhalved &amp; non-<code>SUB</code> vs <code>SUB</code> halved on any shot (<code>seg2:0x09e6</code>), <code>DoShot</code> <code>Random(100)≤str</code> (integer <code>div 2</code>, no 95 cap, <code>seg2:0x0a78</code>), Kamikaze 2× atk &amp; CAR/BTL priority, neutral <code>resolveBattle</code>, Vichy 50% net FRA→GER transfer (<code>seg1:0x2b28</code>, no double bomb repair) &amp; hold-France check, <code>origValue</code> scoring, Move RP cost <code>sum(unitCost×count)/100</code> (<code>seg2:0x1b31</code>/<code>0x1eb0</code>), AA fire <code>Random(100)≤aaGuns</code> (<code>seg2:0x1c17</code>), Shore Bombardment <code>Random(100)≤10</code> active BTLs only (<code>seg6:0x1855</code>, <code>seg2:0x3714</code>), Strategic Bombing <code>Random(3)</code> dmg + <code>fac/100</code>, <code>aa/50</code>, <code>strip/50</code> (<code>seg2:0x328c</code>), Submarine port blockade <code>Random(100)&gt;50</code> for <code>1</code> RP/SUB (<code>seg1:0x2950</code>), US/USSR commitment ramp <code>round(50*axis/start)-(10|15)+Random(5)</code> (<code>seg1:0x2770</code>), Atomic Research <code>+1/step</code> (reset each turn, unlock <code>&gt;10</code>, <code>seg6:0x3c4a</code>/<code>seg3:0x1150</code>), Atomic Bomb <code>Random(3)+2</code> value loss only (<code>seg6:0x3b76</code>), all 114 tiles &amp; starting units match <code>TFRMMAIN.dfm</code>.<br />
                  - Binary-verified Events (<code>seg3:0x17df</code>): <code>9</code> (<code>BOMBING.BMP</code>, UK cost ×2), <code>A</code> (<code>GERMSTAL.BMP</code>, RUS cost ÷2), <code>B</code> (<code>RUSSIAN.BMP</code>, RUS cost ×3 + <code>ussrNoNeutrals</code>), <code>D</code>/<code>E</code> (GER FTR/BOM), <code>F</code> (<code>V2.BMP</code>, <code>Random(6)+1</code> dmg/turn to UK &amp; FRA, <code>seg6:0x2564</code>), <code>G</code> (<code>UBOAT.BMP</code>, Allied blockade ×2, <code>seg1:0x2a98</code>; fixed earlier F/G swap), <code>K</code> (<code>B17.BMP</code>, Allied bombing dmg ×2, <code>seg2:0x337b</code>), <code>N</code> (<code>SYRIA.BMP</code>, FRA prod ×2, <code>seg1:0x28b5</code>), <code>P</code> (<code>WINTER.BMP</code>, every Winter turn halves combat in <code>origNation=RUS</code> tiles, <code>seg3:0x10d7</code>), <code>Q</code> (<code>CODES.BMP</code>, USA sea +10 Atk &amp; +10 Def, <code>seg1:0x0a5f</code>/<code>0x0ba1</code>).<br /><br />
                  <em>Approximations &amp; Not Yet Ported:</em><br />
                  - Upgraded strategic AI with global <strong>AI Strength</strong> selector (<code>Easy 1-ply</code> / <code>Normal 5-ply</code> / <code>Hard 10-ply</code> / <code>Master 15-ply</code>): zero handicaps or policy/feature diffs between levels. Uses combined-arms order (Economy → Bombard → Air → Transport → Land → Naval → Air Rescue), exact v3.07 MC battle sim, exact event-aware economy (9/A/B/G/K/Q &amp; Atomic BOM), multi-stack INF boarding, emergency unbased air evacuation, and frontline-focused <code>1/5/10/15-ply</code> alternating rollout (2-round compound cap, <code>0.65/0.85</code> blend).<br />
                  - Approximate constants: amphibious cap <code>20</code> rounds.<br />
                  - Not wired yet: coup/swap events <code>4,5,6,H,I</code>, network multiplayer, <code>*.W2S</code> setups, and persistent High Score Gallery.
                </div>
              </div>`
            : `<img src="assets/splash.png" alt="WinWar II 3.0" />`
          }
        </div>
        <div class="splash-right">
          <div class="splash-title">
            <h1>WinWar II</h1>
            <p>© 1995 Silicon Commander Games</p>
            <p style="font-size:11px;color:#b8d8ff;">v3.10 Web Port · Fingal's Cave BGM</p>
          </div>
          <div class="splash-btns">
            <button class="win-btn primary" id="sp-new">Begin a <u>N</u>ew Game</button>
            <button class="win-btn" id="sp-load" ${hasSave ? '' : 'disabled'}><u>O</u>pen a Saved Game</button>
            <button class="win-btn" id="sp-quick">Quick Play (Germany vs AI)</button>
            <button class="win-btn" id="sp-usa">Quick Play (USA vs AI)</button>
            <button class="win-btn" id="sp-help">View <u>D</u>ocumentation</button>
            <button class="win-btn" id="sp-credits">${showingCredits ? 'Show Photo' : 'WinWar II 3.0 Credits'}</button>
            <button class="win-btn" id="sp-about">About Web Port...</button>
            <button class="win-btn" id="sp-close">Not <u>T</u>his Time</button>
          </div>
        </div>
      `;
      el.querySelector('#sp-new').onclick = () => { closeModal(); showNewGameModal(); };
      el.querySelector('#sp-quick').onclick = () => { closeModal(); startNewGame({ humans: { GER: true } }); };
      el.querySelector('#sp-usa').onclick = () => { closeModal(); startNewGame({ humans: { USA: true } }); };
      el.querySelector('#sp-load').onclick = () => { closeModal(); loadGame(); };
      el.querySelector('#sp-help').onclick = showHelpModal;
      el.querySelector('#sp-credits').onclick = () => { showingCredits = !showingCredits; redraw(); };
      el.querySelector('#sp-about').onclick = showAboutModal;
      el.querySelector('#sp-close').onclick = closeModal;
    };
    redraw();
    openModal('WinWar II 3.0', el, [], { flush: true });
  }

  function showNewGameModal() {
    const humans = { GER: true };
    const el = document.createElement('div');
    el.style.minWidth = '540px';
    el.innerHTML = `
      <div style="display:flex;align-items:baseline;gap:12px;margin-bottom:8px;">
        <span style="font-family:'Times New Roman',serif;font-size:28px;color:#0000cc;text-decoration:underline;font-weight:bold;">WinWar II</span>
        <span style="font-family:'Times New Roman',serif;font-size:18px;color:#000080;">New Game Options</span>
      </div>
      <div class="ng-grid">
        <div class="ng-side allies"><h3>The Allies</h3><div id="ng-a"></div></div>
        <div class="ng-side axis"><h3>The Axis</h3><div id="ng-x"></div></div>
      </div>
      <div class="ng-sliders">
        <div>
          <div class="ng-slider-row"><span>Randomness:</span><input type="range" id="ng-ar" min="0" max="20" step="0.5" value="5" /><span class="ng-slider-val" id="ng-ar-v">5.0</span></div>
          <div class="ng-slider-row"><span>Production:</span><input type="range" id="ng-ap" min="0.25" max="3" step="0.05" value="1" /><span class="ng-slider-val" id="ng-ap-v">1.00</span></div>
        </div>
        <div>
          <div class="ng-slider-row"><span>Randomness:</span><input type="range" id="ng-xr" min="0" max="20" step="0.5" value="5" /><span class="ng-slider-val" id="ng-xr-v">5.0</span></div>
          <div class="ng-slider-row"><span>Production:</span><input type="range" id="ng-xp" min="0.25" max="3" step="0.05" value="1" /><span class="ng-slider-val" id="ng-xp-v">1.00</span></div>
        </div>
      </div>
      <div style="display:flex;gap:14px;flex-wrap:wrap;align-items:center;">
        <label style="display:inline-flex;align-items:center;gap:5px;font-weight:bold;">
          AI Strength:
          <select id="ng-ai" style="font-family:inherit;font-size:11px;">
            <option value="easy">Easy (1-ply)</option>
            <option value="normal" selected>Normal (5-ply)</option>
            <option value="hard">Hard (10-ply)</option>
            <option value="master">Master (15-ply)</option>
          </select>
        </label>
        <button type="button" class="win-btn" id="ng-ai-help" title="Compare AI difficulty levels" style="padding:1px 6px;font-weight:bold;margin-left:-8px;">?</button>
        <label style="display:inline-flex;align-items:center;gap:5px;font-weight:bold;"><input type="checkbox" id="ng-ffa" /> Free For All Mode</label>
        <label style="display:inline-flex;align-items:center;gap:5px;font-weight:bold;"><input type="checkbox" id="ng-stealth" checked /> Stealth Submarines</label>
      </div>
      <div id="ng-ai-info" class="ng-ai-info hidden"></div>
    `;
    ['USA','UK','RUS','FRA','GER','IT','JAP'].forEach(id => {
      const n = D.nations[id];
      const row = document.createElement('div');
      row.className = 'ng-row';
      row.innerHTML = `<img src="${n.flag}" /><strong>${n.name}</strong><button class="win-btn">${humans[id] ? 'Human' : 'Computer'}</button>`;
      row.querySelector('button').onclick = (e) => {
        humans[id] = !humans[id];
        e.target.textContent = humans[id] ? 'Human' : 'Computer';
      };
      (n.side === 'allies' ? el.querySelector('#ng-a') : el.querySelector('#ng-x')).appendChild(row);
    });
    const bindRng = (id, vid, dec) => {
      const inp = el.querySelector(id), lbl = el.querySelector(vid);
      inp.oninput = () => { lbl.textContent = Number(inp.value).toFixed(dec); };
    };
    bindRng('#ng-ar', '#ng-ar-v', 1);
    bindRng('#ng-xr', '#ng-xr-v', 1);
    bindRng('#ng-ap', '#ng-ap-v', 2);
    bindRng('#ng-xp', '#ng-xp-v', 2);
    const aiSel = el.querySelector('#ng-ai');
    const aiInfo = el.querySelector('#ng-ai-info');
    const renderNgAiInfo = () => {
      aiInfo.innerHTML = buildAITableHTML(aiSel.value, true);
    };
    el.querySelector('#ng-ai-help').onclick = () => {
      const willShow = aiInfo.classList.contains('hidden');
      aiInfo.classList.toggle('hidden', !willShow);
      if (willShow) renderNgAiInfo();
    };
    aiSel.onchange = () => {
      if (!aiInfo.classList.contains('hidden')) renderNgAiInfo();
    };
    openModal('New Game Options', el, [
      { label: 'Cancel', onClick: closeModal },
      { label: 'OK', primary: true, onClick: () => {
        if (!Object.values(humans).some(Boolean)) { showToast('Please make at least one Player Human.'); return; }
        closeModal();
        startNewGame({
          humans,
          alliedProd: Number(el.querySelector('#ng-ap').value),
          axisProd: Number(el.querySelector('#ng-xp').value),
          alliedRandom: Number(el.querySelector('#ng-ar').value),
          axisRandom: Number(el.querySelector('#ng-xr').value),
          aiLevel: el.querySelector('#ng-ai').value,
          freeForAll: el.querySelector('#ng-ffa').checked,
          stealthSubs: el.querySelector('#ng-stealth').checked,
        });
      }},
    ]);
  }

  function startNewGame(cfg) {
    state = makeInitialState(cfg);
    rebuildTileIndex();
    buildBoardDOM();
    runProduction(curNationId());
    maybeQueueTurnEvent();
    if (curNation().human) {
      centerOnCapital(curNationId());
      renderAll();
      if (state.pendingEvent) {
        const ev = state.pendingEvent;
        state.pendingEvent = null;
        showNewTurnEventModal(ev, () => showProductionModal(curNationId()));
      } else {
        showProductionModal(curNationId());
      }
    } else {
      aiBusy = true;
      renderAll();
      setTimeout(() => {
        const logs = runAI(curNationId());
        const nid0 = curNationId();
        const crashed = findUnbasedAir(nid0);
        if (crashed.length > 0) {
          destroyUnbasedAir(nid0);
          const nLost = crashed.reduce((a, x) => a + x.ftrs + x.bmbs, 0);
          logs.push(`${NATION_ADJ[nid0] || curNation().name} lost ${nLost} unbased air unit(s)!`);
        }
        aiBusy = false;
        renderAll();
        if (logs.length > 0 && !state.options.autoCloseAI && Object.values(state.nations).some(x => x.human)) {
          showComputerLogModal(nid0, logs, advanceTurn);
        } else {
          advanceTurn();
        }
      }, 220);
    }
    syncAudioUI();
  }

  function drawProdChart(canvas, hist, color) {
    const ctx = canvas.getContext('2d');
    const W = canvas.width, H = canvas.height;
    ctx.fillStyle = '#c0c0c0';
    ctx.fillRect(0, 0, W, H);
    const padL = 40, padR = 18, padT = 22, padB = 30;
    const pw = W - padL - padR, ph = H - padT - padB;
    const vals = hist.length ? hist : [0];
    const maxV = Math.max(10, Math.ceil(Math.max(...vals) * 1.15 / 10) * 10);

    // 3D-style back wall matching ww6.jpg
    const d3 = 12;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(padL + d3, padT - d3, pw - d3, ph);
    ctx.strokeStyle = '#606060';
    ctx.strokeRect(padL + d3, padT - d3, pw - d3, ph);
    ctx.fillStyle = '#808080';
    ctx.beginPath();
    ctx.moveTo(padL, padT); ctx.lineTo(padL + d3, padT - d3);
    ctx.lineTo(padL + d3, padT + ph - d3); ctx.lineTo(padL, padT + ph);
    ctx.closePath(); ctx.fill(); ctx.stroke();

    // Y ticks
    ctx.fillStyle = '#000'; ctx.font = 'bold 10px Arial'; ctx.textAlign = 'right';
    for (let i = 0; i <= 5; i++) {
      const y = padT + ph - (i / 5) * ph;
      const v = Math.round((i / 5) * maxV);
      ctx.fillText(String(v), padL - 5, y + 3);
      ctx.strokeStyle = '#d8d8d8';
      ctx.beginPath(); ctx.moveTo(padL + d3, y - d3); ctx.lineTo(padL + pw, y - d3); ctx.stroke();
    }

    // 3D Bars
    const slotW = (pw - d3) / vals.length;
    const barW = Math.max(8, Math.min(90, slotW * 0.72));
    vals.forEach((v, i) => {
      const bh = Math.max(2, (v / maxV) * ph);
      const x = padL + i * slotW + (slotW - barW) / 2;
      const y = padT + ph - bh;
      // Front face
      ctx.fillStyle = color;
      ctx.fillRect(x, y, barW, bh);
      // Top bevel face
      ctx.fillStyle = color === '#0000cc' ? '#3344ff' : '#cc3333';
      ctx.beginPath();
      ctx.moveTo(x, y); ctx.lineTo(x + d3, y - d3);
      ctx.lineTo(x + barW + d3, y - d3); ctx.lineTo(x + barW, y);
      ctx.closePath(); ctx.fill();
      // Right bevel face
      ctx.fillStyle = color === '#0000cc' ? '#000080' : '#660000';
      ctx.beginPath();
      ctx.moveTo(x + barW, y); ctx.lineTo(x + barW + d3, y - d3);
      ctx.lineTo(x + barW + d3, y + bh - d3); ctx.lineTo(x + barW, y + bh);
      ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#800000'; ctx.textAlign = 'center';
      ctx.fillText(String(i + 1), x + barW / 2, padT + ph + 13);
    });
    ctx.fillStyle = '#000'; ctx.textAlign = 'center';
    ctx.fillText('Turn', padL + pw / 2, H - 5);
  }

  function showProductionModal(nid) {
    const n = state.nations[nid];
    const p = n.lastProd || {
      prev: 0, gross: 0, bombRepair: 0, blockaded: 0,
      net: 0, granted: 0, commitPct: Math.round(n.commit * 100), total: Math.round(n.resources),
    };
    const net = (p.net !== undefined) ? p.net : Math.max(0, p.gross - p.bombRepair - p.blockaded);
    const el = document.createElement('div');
    el.className = 'prod-wrap';
    el.innerHTML = `
      <div class="prod-header">
        <img src="${n.flag}" alt="${n.name}" />
        <div class="prod-header-name">${n.name} — Turn ${state.turn}</div>
      </div>
      <div class="prod-body">
        <div>
          <div class="prod-h">Production This Turn:</div>
          <div class="prod-grid">
            <span>Gross Production:</span><span class="prod-val">${p.gross}</span>
            <span>Bombing Repair:</span><span class="prod-val bad">${p.bombRepair}</span>
            <span>Resources Blockaded:</span><span class="prod-val bad">${p.blockaded}</span>
            <div class="prod-sep"></div>
            <span>Net Production:</span><span class="prod-val">${net}</span>
            <span>Resources Granted:</span><span class="prod-val">${p.granted}</span>
            <span>Left Over:</span><span class="prod-val">${p.prev}</span>
            <div class="prod-sep"></div>
            <span>Total Resources:</span><span class="prod-val">${p.total}</span>
          </div>
          ${(nid === 'USA' || nid === 'RUS') ? `
            <div class="prod-commit">
              <span>${nid === 'USA' ? 'US' : 'USSR'} Commitment:</span>
              <span class="prod-val" style="min-width:50px;">${p.commitPct}%</span>
            </div>` : ''}
        </div>
        <div>
          <div class="prod-h">Historical Net Production:</div>
          <div class="prod-chart-box"><canvas id="prod-canvas" width="340" height="248"></canvas></div>
        </div>
      </div>
      <div class="prod-foot">
        <button class="win-btn primary" id="prod-close" style="min-width:110px;">Close</button>
      </div>
    `;
    el.querySelector('#prod-close').onclick = closeModal;
    openModal('Production', el, [], { flush: true });
    drawProdChart(el.querySelector('#prod-canvas'), n.prodHistory || [net], n.side === 'axis' ? '#aa0000' : '#0000cc');
  }

  function showBuildUnitsModal() {
    const t = tileByCode[selectedCode];
    const n = curNation();
    if (!t || t.kind !== 'land' || t.nation !== n.id) return;
    let remFac = t.factories - t.unitsBuilt;
    let remRP = Math.round(n.resources);
    const hasPort = !!t.port && !!tileByCode[t.port];
    const portBlocked = hasPort && visibleEnemyUnitsOf(tileByCode[t.port], n.id).some(u => UNITS[u.code].cls === 'sea');
    const canBuildSea = hasPort && !portBlocked;
    const qty = Object.fromEntries(UNIT_ORDER.map(c => [c, 0]));
    let selected = 'INF';
    const el = document.createElement('div');

    const commitBuild = (intoActive) => {
      const entries = Object.entries(qty).filter(([, q]) => q > 0);
      if (!entries.length) { closeModal(); return; }
      let built = 0;
      entries.forEach(([code, q]) => {
        const ut = UNITS[code];
        const dst = ut.cls === 'sea' ? tileByCode[t.port] : t;
        n.resources -= unitCost(n.id, code) * q;
        t.unitsBuilt += q;
        mergeUnit(dst, { nation: n.id, code, count: q, move: 0, active: intoActive, bombed: false });
        built += q;
      });
      playSfx('goodmov');
      setMsg(`Built ${built} unit(s) into ${intoActive ? 'Active' : 'Reserves'} at ${t.name}.`);
      closeModal(); renderAll();
    };

    const redraw = () => {
      const u = UNITS[selected];
      const uCost = unitCost(n.id, selected);
      el.innerHTML = `
        <div class="bf-grid">
          <div>
            <div style="margin-bottom:2px;font-weight:bold;">Unit Types</div>
            <div class="bevel-field bf-list" id="bf-types"></div>
          </div>
          <div>
            <div style="margin-bottom:2px;font-weight:bold;">Quantity to Build <small style="font-weight:normal;">(click -1)</small></div>
            <div class="bevel-field bf-list" id="bf-qty"></div>
          </div>
          <div>
            <div class="bf-detail-head">
              <img src="assets/u_self_${selected}.png" />
              <span>${u.name}</span>
            </div>
            <div class="bf-stats">
              <span>Attack Strength:</span><span class="bf-stat-val">${unitAtk(n.id, selected)}</span>
              <span>Defense Strength:</span><span class="bf-stat-val">${unitDef(n.id, selected)}</span>
              <span>Movement Rate:</span><span class="bf-stat-val">${unitMove(n.id, selected)}</span>
              <span>Cost:</span><span class="bf-stat-val">${uCost}</span>
            </div>
            <div class="bf-desc">${UNIT_DESCS[selected]}${u.cls === 'sea' && !hasPort ? '<br /><strong>(Requires a Port!)</strong>' : (u.cls === 'sea' && portBlocked ? '<br /><strong style="color:#800000;">(Port occupied by enemy fleet!)</strong>' : '')}</div>
          </div>
        </div>
        <div class="bf-summary">
          <span>Available Resources: <span class="bf-stat-val" style="padding:2px 8px;">${remRP}</span></span>
          <span>Available Factories: <span class="bf-stat-val" style="padding:2px 8px;">${remFac}</span></span>
          ${hasPort ? `<span style="font-weight:normal;color:${portBlocked ? '#800000' : '#333'};">Port: <strong>${t.port}</strong>${portBlocked ? ' (blocked)' : ''}</span>` : ''}
        </div>
        <div class="bf-btns">
          <button class="win-btn" id="bf-res">Build into Reserves</button>
          <button class="win-btn primary" id="bf-act">Build into Active</button>
          <button class="win-btn" id="bf-cancel">Cancel</button>
        </div>
      `;
      const tl = el.querySelector('#bf-types');
      const ql = el.querySelector('#bf-qty');
      UNIT_ORDER.forEach(code => {
        const ut = UNITS[code];
        const cost = unitCost(n.id, code);
        const canAdd = remFac > 0 && remRP >= cost && (ut.cls !== 'sea' || canBuildSea);
        const r1 = document.createElement('div');
        r1.className = 'bf-row' + (selected === code ? ' selected' : '') + (!canAdd && qty[code] === 0 ? ' disabled' : '');
        r1.innerHTML = `<img src="assets/u_self_${code}.png" /><span>${ut.name}:</span><span class="bf-num">${cost}</span>`;
        r1.onclick = () => {
          selected = code;
          if (canAdd) { qty[code]++; remFac--; remRP -= cost; }
          redraw();
        };
        tl.appendChild(r1);

        const r2 = document.createElement('div');
        r2.className = 'bf-row' + (selected === code ? ' selected' : '');
        r2.innerHTML = `<img src="assets/u_self_${code}.png" /><span>${ut.name}:</span><span class="bf-num">${qty[code]}</span>`;
        r2.onclick = () => {
          selected = code;
          if (qty[code] > 0) { qty[code]--; remFac++; remRP += cost; }
          redraw();
        };
        ql.appendChild(r2);
      });
      el.querySelector('#bf-res').onclick = () => commitBuild(false);
      el.querySelector('#bf-act').onclick = () => commitBuild(true);
      el.querySelector('#bf-cancel').onclick = closeModal;
    };
    redraw();
    openModal(`Build Forces — ${t.name}`, el, []);
  }

  function showActResModal() {
    const t = tileByCode[selectedCode];
    const nid = curNationId();
    if (!t) return;
    const mine = t.units.filter(u => u.nation === nid && u.count > 0);
    if (!mine.length) return;

    // Group units by (code, move, bombed) so partial splits adjust Active vs Reserve cleanly
    const map = new Map();
    mine.forEach(u => {
      const key = `${u.code}|${u.move}|${u.bombed ? 1 : 0}`;
      if (!map.has(key)) {
        map.set(key, { key, code: u.code, move: u.move, bombed: !!u.bombed, activeCnt: 0, reserveCnt: 0 });
      }
      const g = map.get(key);
      if (u.active) g.activeCnt += u.count;
      else g.reserveCnt += u.count;
    });
    const orderIdx = c => UNIT_ORDER.indexOf(c);
    const groups = Array.from(map.values()).sort((a, b) => orderIdx(a.code) - orderIdx(b.code) || b.move - a.move);
    let selIdx = 0;

    const el = document.createElement('div');
    const redraw = () => {
      const g = groups[selIdx];
      const total = g.activeCnt + g.reserveCnt;
      el.innerHTML = `
        <div class="note-box" style="max-width:446px;">
          Click a row in <strong>Active</strong> to add 1 from Reserves, or click a row in <strong>Reserves</strong> to add 1 from Active (or use the slider/buttons below).
        </div>
        <div class="ar-grid">
          <div>
            <div style="font-weight:bold;margin-bottom:2px;">Active Units (will move):</div>
            <div class="bevel-field ar-list" id="ar-act"></div>
          </div>
          <div>
            <div style="font-weight:bold;margin-bottom:2px;">Reserves (stay put):</div>
            <div class="bevel-field ar-list" id="ar-res"></div>
          </div>
        </div>
        <div class="bevel-in ar-slider-wrap">
          <div class="ar-slider-row">
            <span style="min-width:110px;">${UNITS[g.code].name} (mv ${g.move}):</span>
            <span id="ar-act-lbl" style="color:#006400;min-width:58px;">Act: ${g.activeCnt}</span>
            <input type="range" id="ar-range" min="0" max="${total}" value="${g.reserveCnt}" />
            <span id="ar-res-lbl" style="color:#444;min-width:58px;text-align:right;">Res: ${g.reserveCnt}</span>
          </div>
          <div class="ar-quick">
            <div style="display:flex;gap:3px;">
              <button class="win-btn" id="ar-all-act">All Active</button>
              <button class="win-btn" id="ar-half">Half / Half</button>
              <button class="win-btn" id="ar-all-res">All Reserve</button>
            </div>
            <div style="display:flex;gap:3px;">
              <button class="win-btn" id="ar-m1" title="Move 1 to Active">← 1</button>
              <button class="win-btn" id="ar-p1" title="Move 1 to Reserve">1 →</button>
            </div>
          </div>
        </div>
      `;

      const actBox = el.querySelector('#ar-act');
      const resBox = el.querySelector('#ar-res');
      groups.forEach((item, idx) => {
        const mvTag = item.move !== unitMove(nid, item.code) ? ` <small>(mv ${item.move})</small>` : '';
        const r1 = document.createElement('div');
        r1.className = 'ar-row' + (idx === selIdx ? ' selected' : '');
        r1.title = 'Click to add 1 from Reserves';
        r1.innerHTML = `<img src="${spriteFor(null, item.code, 'self')}" /><span>${UNITS[item.code].name}${mvTag}</span><span class="ar-cnt">${item.activeCnt}</span>`;
        r1.onclick = () => {
          selIdx = idx;
          if (item.reserveCnt > 0) { item.reserveCnt--; item.activeCnt++; }
          redraw();
        };
        actBox.appendChild(r1);

        const r2 = document.createElement('div');
        r2.className = 'ar-row' + (idx === selIdx ? ' selected' : '');
        r2.title = 'Click to add 1 from Active';
        r2.innerHTML = `<img src="${spriteFor(null, item.code, sideOf(nid))}" /><span>${UNITS[item.code].name}${mvTag}</span><span class="ar-cnt">${item.reserveCnt}</span>`;
        r2.onclick = () => {
          selIdx = idx;
          if (item.activeCnt > 0) { item.activeCnt--; item.reserveCnt++; }
          redraw();
        };
        resBox.appendChild(r2);
      });

      const rng = el.querySelector('#ar-range');
      rng.oninput = () => {
        g.reserveCnt = Number(rng.value);
        g.activeCnt = total - g.reserveCnt;
        el.querySelector('#ar-act-lbl').textContent = `Act: ${g.activeCnt}`;
        el.querySelector('#ar-res-lbl').textContent = `Res: ${g.reserveCnt}`;
        const actSpans = actBox.querySelectorAll('.ar-cnt');
        const resSpans = resBox.querySelectorAll('.ar-cnt');
        if (actSpans[selIdx]) actSpans[selIdx].textContent = g.activeCnt;
        if (resSpans[selIdx]) resSpans[selIdx].textContent = g.reserveCnt;
      };
      el.querySelector('#ar-all-act').onclick = () => { g.activeCnt = total; g.reserveCnt = 0; redraw(); };
      el.querySelector('#ar-all-res').onclick = () => { g.activeCnt = 0; g.reserveCnt = total; redraw(); };
      el.querySelector('#ar-half').onclick = () => { g.activeCnt = Math.ceil(total / 2); g.reserveCnt = total - g.activeCnt; redraw(); };
      el.querySelector('#ar-m1').onclick = () => { if (g.reserveCnt > 0) { g.reserveCnt--; g.activeCnt++; redraw(); } };
      el.querySelector('#ar-p1').onclick = () => { if (g.activeCnt > 0) { g.activeCnt--; g.reserveCnt++; redraw(); } };
    };

    const applySplit = () => {
      // Preserve other nations' units in this tile, replace current nation's units with split groups
      t.units = t.units.filter(u => u.nation !== nid);
      groups.forEach(g => {
        if (g.activeCnt > 0) {
          t.units.push({ uid: Math.random().toString(36).slice(2, 9), nation: nid, code: g.code, count: g.activeCnt, move: g.move, active: true, bombed: g.bombed });
        }
        if (g.reserveCnt > 0) {
          t.units.push({ uid: Math.random().toString(36).slice(2, 9), nation: nid, code: g.code, count: g.reserveCnt, move: g.move, active: false, bombed: g.bombed });
        }
      });
      closeModal();
      renderAll();
    };

    redraw();
    openModal(`Assign Active/Reserves — ${t.name}`, el, [
      { label: 'Cancel', onClick: closeModal },
      { label: 'OK', primary: true, onClick: applySplit },
    ]);
  }

  function showUnitListModal(code) {
    const t = tileByCode[code || selectedCode];
    if (!t) return;
    const nid = curNationId();
    const rows = t.units.filter(u => isUnitVisibleTo(u, nid)).map(u => `<tr><td><img src="${state.nations[u.nation].flag}" style="width:22px;height:13px;vertical-align:middle;margin-right:4px;" />${state.nations[u.nation].name}</td><td><img src="${spriteFor(u.nation, u.code)}" style="width:16px;height:16px;vertical-align:middle;margin-right:4px;" />${UNITS[u.code].name}</td><td class="num">${u.count}</td><td class="num">${u.move}</td><td>${u.active ? 'Active' : 'Reserve'}</td></tr>`).join('');
    openModal(`Unit List — ${t.name}`, rows ? `<table class="ww-table"><tr><th>Nation</th><th>Unit</th><th class="num">Qty</th><th class="num">Move</th><th>Status</th></tr>${rows}</table>` : '<div>No units in this zone.</div>', [
      { label: 'Close', primary: true, onClick: closeModal },
    ]);
  }

  function showDeploymentModal() {
    const nid = curNationId();
    const groups = state.tiles.filter(t => t.units.some(u => u.nation === nid));
    const unbased = findUnbasedAir(nid);
    const el = document.createElement('div');
    el.innerHTML = `<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;min-width:380px;">
      <div><strong>Your Forces (${groups.length})</strong><div class="bevel-field" style="height:220px;overflow:auto;" id="dp-l"></div></div>
      <div><strong style="color:#800000;">Unbased Aircraft (${unbased.length})</strong><div class="bevel-field" style="height:220px;overflow:auto;" id="dp-r"></div></div>
    </div>`;
    groups.forEach(t => {
      const cnt = t.units.filter(u => u.nation === nid).reduce((a, u) => a + u.count, 0);
      const d = document.createElement('div');
      d.className = 'build-item';
      d.innerHTML = `<span>${t.name}</span><span style="margin-left:auto;">${cnt} units</span>`;
      d.onclick = () => { selectedCode = t.code; centerOnTile(t); renderAll(); closeModal(); };
      el.querySelector('#dp-l').appendChild(d);
    });
    unbased.forEach(({ tile, ftrs, bmbs }) => {
      const d = document.createElement('div');
      d.className = 'build-item';
      d.innerHTML = `<span style="color:#800000;">${tile.name}</span><span style="margin-left:auto;">${ftrs}F / ${bmbs}B</span>`;
      d.onclick = () => { selectedCode = tile.code; centerOnTile(tile); renderAll(); closeModal(); };
      el.querySelector('#dp-r').appendChild(d);
    });
    openModal('Deployment List', el, [{ label: 'Close', primary: true, onClick: closeModal }]);
  }

  function showGrantModal() {
    const n = curNation();
    const allies = Object.values(state.nations).filter(x => x.side === n.side && x.id !== n.id);
    const el = document.createElement('div');
    el.innerHTML = `<div class="note-box">Grant resources to an ally (arrives at the start of their next turn). Available: <strong>${Math.round(n.resources)} RP</strong>.</div>
      <div style="display:flex;gap:8px;align-items:center;">
        <select id="gr-to">${allies.map(a => `<option value="${a.id}">${a.name}</option>`).join('')}</select>
        <input type="number" id="gr-amt" min="1" max="${Math.floor(n.resources)}" value="${Math.min(5, Math.floor(n.resources))}" style="width:70px;" /> RP
      </div>`;
    openModal('Grant Resources', el, [
      { label: 'Cancel', onClick: closeModal },
      { label: 'Grant', primary: true, onClick: () => {
        const amt = Math.min(Math.floor(n.resources), Math.max(0, Number(el.querySelector('#gr-amt').value)));
        const to = state.nations[el.querySelector('#gr-to').value];
        if (!to || amt <= 0) { closeModal(); return; }
        n.resources -= amt;
        to.grantedPending = (to.grantedPending || 0) + amt;
        setMsg(`Granted ${amt} RP to ${to.name}.`);
        closeModal(); renderBar();
      }},
    ]);
  }

  function showCombatModal(res, fromName, toName) {
    const fmt = (obj) => Object.keys(obj).length
      ? Object.entries(obj).map(([c, n]) => `<div>${UNITS[c].name}: <strong style="color:#800000;">-${n}</strong></div>`).join('')
      : '<div style="color:#666;">None</div>';
    openModal('Battle Results', `
      <div class="note-box"><strong>${fromName} → ${toName}</strong>${res.notes.length ? '<br />' + res.notes.join('<br />') : ''}</div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;min-width:300px;">
        <div class="bevel-field" style="padding:6px;"><strong>Attacker (${state.nations[res.attNat].name})</strong><hr />${fmt(res.attLosses)}</div>
        <div class="bevel-field" style="padding:6px;"><strong>Defender (${state.nations[res.defNat].name})</strong><hr />${fmt(res.defLosses)}</div>
      </div>`, [{ label: 'Close', primary: true, onClick: closeModal }]);
  }

  const NATION_CHART_COLORS = {
    GER: '#222222', FRA: '#3366ff', IT: '#008800', RUS: '#cc0000',
    JAP: '#ff4444', UK: '#000088', USA: '#00aacc',
  };

  function showScoresModal() {
    const curSnap = snapshotScores();
    const series = [...state.scores, curSnap];
    const ax = curSnap.axis, al = curSnap.allies;
    const tot = Math.max(1, ax + al);
    const axPct = Math.round((ax / tot) * 100);
    let mode = 'nation';
    const el = document.createElement('div');
    el.className = 'sc-wrap';
    el.innerHTML = `
      <div class="sc-topbar">
        <div class="sc-panel-title">Historical Scores</div>
        <div class="sc-radios">
          <label><input type="radio" name="sc-mode" value="nation" checked /> Nation Scores</label>
          <label><input type="radio" name="sc-mode" value="alliance" /> Alliance Scores</label>
        </div>
      </div>
      <div class="sc-chart-card"><canvas id="sc-hist" width="590" height="190"></canvas></div>
      <div class="sc-bottom">
        <div>
          <div class="sc-panel-title" style="margin-bottom:4px;">Scores on Turn ${state.turn}</div>
          <div class="sc-chart-card"><canvas id="sc-cur" width="356" height="132"></canvas></div>
        </div>
        <div style="display:flex;flex-direction:column;justify-content:space-between;height:100%;">
          <div>
            <div class="sc-summary-box" style="color:#000080;">Allied Score: ${al}</div>
            <div class="sc-summary-box" style="color:#800000;">Axis Score: ${ax} (${axPct}%)</div>
            <div style="font-size:10px;color:#fff;text-align:center;line-height:1.35;">
              Axis wins ≥ 120 · Allies win ≤ 40
            </div>
          </div>
          <div style="display:flex;justify-content:flex-end;margin-top:8px;">
            <button class="win-btn primary" id="sc-close" style="min-width:120px;">Close</button>
          </div>
        </div>
      </div>
    `;

    const drawHist = () => {
      const c = el.querySelector('#sc-hist');
      const ctx = c.getContext('2d');
      const W = c.width, H = c.height;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      const padL = 36, padR = 14, padT = 14, padB = 24;
      const pw = W - padL - padR, ph = H - padT - padB;
      const maxY = Math.max(40, mode === 'alliance'
        ? Math.ceil(Math.max(...series.map(s => Math.max(s.allies, s.axis))) * 1.15 / 10) * 10
        : Math.ceil(Math.max(...series.flatMap(s => Object.values(s.byNation || {}))) * 1.15 / 10) * 10);

      ctx.strokeStyle = '#e0e0e0'; ctx.fillStyle = '#000'; ctx.font = '10px Arial'; ctx.textAlign = 'right';
      for (let i = 0; i <= 4; i++) {
        const y = padT + ph - (i / 4) * ph;
        ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + pw, y); ctx.stroke();
        ctx.fillText(String(Math.round((i / 4) * maxY)), padL - 4, y + 3);
      }
      ctx.strokeStyle = '#404040'; ctx.strokeRect(padL, padT, pw, ph);

      const xFor = (i) => series.length <= 1 ? padL + pw / 2 : padL + (i / (series.length - 1)) * pw;
      const yFor = (v) => padT + ph - (v / maxY) * ph;
      const drawLine = (vals, col) => {
        ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 2;
        ctx.beginPath();
        vals.forEach((v, i) => {
          const x = xFor(i), y = yFor(v);
          if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        });
        ctx.stroke();
        vals.forEach((v, i) => { ctx.beginPath(); ctx.arc(xFor(i), yFor(v), 2.5, 0, Math.PI * 2); ctx.fill(); });
      };

      if (mode === 'alliance') {
        drawLine(series.map(s => s.allies), '#0000cc');
        drawLine(series.map(s => s.axis), '#cc0000');
      } else {
        TURN_ORDER.forEach(id => {
          drawLine(series.map(s => (s.byNation && s.byNation[id]) || 0), NATION_CHART_COLORS[id]);
        });
      }
      ctx.fillStyle = '#000'; ctx.textAlign = 'center';
      series.forEach((s, i) => {
        if (series.length <= 12 || i % Math.ceil(series.length / 10) === 0 || i === series.length - 1) {
          ctx.fillText('T' + s.turn, xFor(i), H - 7);
        }
      });
    };

    const drawCur = () => {
      const c = el.querySelector('#sc-cur');
      const ctx = c.getContext('2d');
      const W = c.width, H = c.height;
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
      const padL = 32, padR = 10, padT = 12, padB = 22;
      const pw = W - padL - padR, ph = H - padT - padB;
      const vals = TURN_ORDER.map(id => curSnap.byNation[id] || 0);
      const maxV = Math.max(10, Math.ceil(Math.max(...vals) * 1.15 / 5) * 5);
      ctx.strokeStyle = '#404040'; ctx.strokeRect(padL, padT, pw, ph);
      const sw = pw / TURN_ORDER.length;
      TURN_ORDER.forEach((id, i) => {
        const v = vals[i];
        const bh = Math.max(2, (v / maxV) * ph);
        const bw = sw * 0.65;
        const x = padL + i * sw + (sw - bw) / 2;
        const y = padT + ph - bh;
        ctx.fillStyle = NATION_CHART_COLORS[id];
        ctx.fillRect(x, y, bw, bh);
        ctx.fillStyle = '#000'; ctx.font = 'bold 9px Arial'; ctx.textAlign = 'center';
        ctx.fillText(String(v), x + bw / 2, y - 2);
        ctx.fillText(id, x + bw / 2, H - 6);
      });
    };

    el.querySelectorAll('input[name="sc-mode"]').forEach(rb => {
      rb.onchange = () => { mode = rb.value; drawHist(); };
    });
    el.querySelector('#sc-close').onclick = closeModal;
    openModal('Current Score', el, [], { flush: true });
    drawHist();
    drawCur();
  }

  function buildAITableHTML(highlightKey, compact = false) {
    const keys = ['easy', 'normal', 'hard', 'master'];
    const thCls = k => `ctr${highlightKey === k ? ' ai-hl' : ''}`;
    const tdCls = (k, extra = '') => `ctr${highlightKey === k ? ' ai-hl' : ''}${extra ? ' ' + extra : ''}`;
    const boolCell = (k, v, yesText = 'Yes', noText = 'No') =>
      `<td class="${tdCls(k, v ? 'ai-yes' : 'ai-no')}">${v ? yesText : noText}</td>`;
    const rows = [
      ['Search Depth (Alternating Plies)', ...keys.map(k => `<td class="${tdCls(k)}"><strong>${AI_PROFILES[k].searchPlies}-ply</strong></td>`)],
      ['MC Battle Sim Trials', ...keys.map(k => `<td class="${tdCls(k)}">${AI_PROFILES[k].mcTrials}</td>`)],
      ['Plan Beam Width', ...keys.map(k => `<td class="${tdCls(k)}">${AI_PROFILES[k].beamWidth}</td>`)],
      ['Coordinated Multi-Stack Assaults', ...keys.map(k => boolCell(k, AI_PROFILES[k].useCoord))],
      ['Economy / Infra / Specials', ...keys.map(k => `<td class="${tdCls(k, 'ai-yes')}">Identical</td>`)],
      ['Cost / Combat / Vision Handicaps', ...keys.map(k => `<td class="${tdCls(k, 'ai-no')}">None</td>`)],
    ];
    const header = keys.map(k => `<th class="${thCls(k)}">${AI_PROFILES[k].label}</th>`).join('');
    const body = rows.map(([label, ...cells]) => `<tr><td>${label}</td>${cells.join('')}</tr>`).join('');
    const note = compact
      ? `<div style="font-size:10px;color:#222;margin-top:5px;line-height:1.3;"><strong>Pure search-depth scaling (NO handicaps):</strong> Every AI level shares the exact same RP, unit costs, rules, economy, Stealth Submarines visibility, and special abilities (bombing, bombard, amphibious, sub blockade, Kamikaze, atomic, grants). Only lookahead depth (<strong>1 / 5 / 10 / 15-ply</strong>), MC precision, beam width, and multi-stack coordination differ.</div>`
      : `<div class="note-box">
          <strong>Zero Handicaps &amp; Identical Policy:</strong> Every AI level uses the exact same RP income, unit costs, combat rules, infrastructure/economy logic, special abilities (bombing, bombard, amphibious, sub blockade, Kamikaze, atomic, ally grants), neutral-attack rules, and <strong>Stealth Submarines</strong> visibility.<br />
          <strong>Pure Search-Depth Scaling (1 / 5 / 10 / 15-ply):</strong> Deeper levels run a frontline-focused alternating mini-board rollout (radius-2 contested theater + compounding territory income &amp; US/USSR commitment ramp) plus deeper air/naval target value scoring.<br />
          <strong>Side Sliders (New Game Options):</strong> <strong>Production</strong> (<code>0.25–3.00</code>) and <strong>Randomness</strong> (<code>0–20</code>) remain available separately if you want explicit handicaps.
        </div>`;
    return `${compact ? '' : note}<table class="ww-table"${compact ? ' style="font-size:10px;"' : ''}><tr><th>Search Capability</th>${header}</tr>${body}</table>${compact ? note : ''}`;
  }

  function showHelpModal(initialTab = 'rules') {
    const validTabs = ['rules', 'ai', 'keys'];
    let activeTab = validTabs.includes(initialTab) ? initialTab : 'rules';
    const unitRows = UNIT_ORDER.map(c => {
      const u = UNITS[c];
      return `<tr><td><img src="assets/u_self_${c}.png" style="width:18px;height:18px;vertical-align:middle;margin-right:4px;" />${u.name}</td><td>${u.cls}</td><td class="num">${u.cost}</td><td class="num">${u.atk}</td><td class="num">${u.def}</td><td class="num">${u.move}</td></tr>`;
    }).join('');
    const el = document.createElement('div');
    el.style.width = '560px';
    el.style.maxWidth = '90vw';
    const render = () => {
      let body = '';
      if (activeTab === 'rules') {
        body = `
          <div class="note-box">
            <strong>Victory:</strong> Axis wins at total original zone value <strong>≥ 120</strong>; Allies win at <strong>≤ 40</strong>.<br />
            <strong>Turn Order (v3.07):</strong> Germany → France → Italy → USSR → Japan → UK → USA.<br />
            <strong>Discounts:</strong> Germany: Fighters (5), Bombers (10), Subs (5). Japan: Transports (3).<br />
            <strong>Buildings:</strong> Factory = 8 RP (unusable same turn), AA Gun = 4 RP, Air Strip = 4 RP.<br />
            <strong>Air Basing:</strong> 1 Air Strip holds <strong>1 plane</strong> (<code>FTR</code>/<code>BOM</code>, shared with allies). 1 Carrier holds <strong>4 <code>FTR</code>s</strong> (own nation only; <strong>no Bombers</strong>). Unbased air units are lost at turn end.<br />
            <strong>Transports &amp; Subs:</strong> Transports carry 2 <code>INF</code> or 1 <code>ARM</code> and auto-carry excess embarked land units when sailing (sunk excess is lost). Subs strike first and halve attacker strength (except <code>SUB</code> vs <code>SUB</code>). Optional <strong>Stealth Submarines</strong> hides enemy <code>SUB</code>s until battle.<br />
            <strong>Combat Notes:</strong> Land vs Air attack/defense is halved and land prioritizes enemy land first. <strong>Air Strike</strong> &amp; <strong>Kamikaze</strong> (Japan Turn 4+, 2× atk) only target enemies in the <strong>same cell</strong> and spend 1 move point. Neutral attacks: Axis, FFA, and USSR (early); USA/UK/FRA cannot attack neutrals. Sea units cannot be built in a port occupied by enemy ships.<br />
            <strong>Commitment:</strong> USA starts at 40% commitment, USSR at 60%.
          </div>
          <table class="ww-table"><tr><th>Unit</th><th>Class</th><th class="num">Cost</th><th class="num">Atk</th><th class="num">Def</th><th class="num">Move</th></tr>${unitRows}</table>
        `;
      } else if (activeTab === 'ai') {
        const curKey = state?.aiLevel || 'normal';
        body = `<div style="margin-bottom:6px;font-size:11px;">Current Game AI Strength: <strong>${(AI_PROFILES[curKey] || AI_PROFILES.normal).label}</strong> (highlighted below). Configure in <strong>Game → New Game...</strong></div>${buildAITableHTML(curKey, false)}`;
      } else {
        body = `
          <div class="note-box">
            <strong>Active / Reserve Toolbar Grid (Top-Left 2×5):</strong> Keys match button positions 1-to-1. Activate shortcuts (<code>W/E/R/T</code>) automatically skip units with <code>M:0</code> movement left.
          </div>
          <table class="ww-table">
            <tr><th>Key / Input</th><th>Action</th></tr>
            <tr><td><span class="kbd">Q</span></td><td>Open Assign Active / Reserves dialog (click a row in Active to add 1 from Reserve, or Reserve to add 1 from Active)</td></tr>
            <tr><td><span class="kbd">W</span> / <span class="kbd">E</span> / <span class="kbd">R</span> / <span class="kbd">T</span></td><td>Activate All / Land / Air / Sea units (excludes <code>M:0</code>)</td></tr>
            <tr><td><span class="kbd">A</span></td><td>Swap Active ↔ Reserve in selected zone</td></tr>
            <tr><td><span class="kbd">S</span> / <span class="kbd">D</span> / <span class="kbd">F</span> / <span class="kbd">G</span></td><td>Reserve All / Land / Air / Sea units</td></tr>
            <tr><td><span class="kbd">B</span></td><td>Open Build Forces dialog (<span class="kbd">A</span> / <span class="kbd">R</span> inside dialog builds Active / Reserve)</td></tr>
            <tr><td><span class="kbd">Esc</span></td><td>Close top dialog, or cancel active mode / clear unit selection</td></tr>
            <tr><td><span class="kbd">Enter</span></td><td>Confirm primary dialog button</td></tr>
            <tr><td>Drag Map / Wheel</td><td>Drag to pan (seamless East-West Pacific wrap); scroll wheel or pinch to zoom (<code>0.3×–1.5×</code>)</td></tr>
          </table>
          <div style="margin-top:8px;font-size:10px;color:#333;line-height:1.4;">
            <strong>Status Bar Toggle:</strong> The leftmost small icon next to sound toggles <strong>Auto-Reserve at Destination</strong> (matches original v3.07 <code>imAuto</code>). Auto-Scroll to Capital is under <strong>Options</strong>.
          </div>
        `;
      }
      el.innerHTML = `
        <div class="ww-tabs">
          <button type="button" class="ww-tab ${activeTab === 'rules' ? 'active' : ''}" data-tab="rules">Rules &amp; Unit Stats</button>
          <button type="button" class="ww-tab ${activeTab === 'ai' ? 'active' : ''}" data-tab="ai">AI Levels</button>
          <button type="button" class="ww-tab ${activeTab === 'keys' ? 'active' : ''}" data-tab="keys">Shortcuts</button>
        </div>
        <div>${body}</div>
      `;
      el.querySelectorAll('.ww-tab').forEach(btn => {
        btn.onclick = () => { activeTab = btn.dataset.tab; render(); };
      });
    };
    render();
    openModal('WinWar II 3.0 — Documentation & Help', el, [{ label: 'Close', primary: true, onClick: closeModal }]);
  }

  function showAboutModal() {
    openModal('About WinWar II 3.0', `<div style="display:flex;gap:12px;align-items:center;max-width:360px;">
      <img src="assets/about_icon.png" style="width:48px;height:48px;image-rendering:pixelated;" />
      <div>
        <div style="font-family:'Times New Roman',serif;font-size:18px;font-weight:bold;color:#000080;">WinWar II 3.0</div>
        <div>Original © 1995 Silicon Commander Games</div>
        <div style="font-size:10px;color:#444;margin-top:4px;">Web port built from the extracted 1995 WinWar II 3.0 assets: 16 regional continent maps, 114 zones, 36 unit sprites, 9 WAV effects, <code>rules.txt</code> AI weights, and the original <strong>Fingal's Cave</strong> MIDI (<code>fingal.mid</code>).</div>
      </div>
    </div>`, [{ label: 'OK', primary: true, onClick: closeModal }]);
  }

  // --- Save / Load ---
  function saveGame() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); showToast('Saved to browser!'); }
    catch (e) { showToast('Save failed: ' + e.message); }
  }
  function loadGame() {
    try {
      const raw = localStorage.getItem(SAVE_KEY);
      if (!raw) { showToast('No save found.'); return; }
      state = JSON.parse(raw);
      rebuildTileIndex(); buildBoardDOM();
      centerOnCapital(curNationId());
      renderAll();
      showToast(`Loaded Turn ${state.turn} (${curNation().name}).`);
    } catch (e) { showToast('Load failed.'); }
  }
  function exportSave() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(state)], { type: 'application/json' }));
    a.download = `winwar2_v3_turn${state.turn}.json`;
    a.click();
  }

  // --- Events ---
  function wireUI() {
    document.querySelectorAll('.menu-item > .menu-trigger').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const it = btn.parentElement;
        const open = it.classList.contains('open');
        document.querySelectorAll('.menu-item').forEach(m => m.classList.remove('open'));
        if (!open) it.classList.add('open');
      };
    });
    document.addEventListener('click', () => document.querySelectorAll('.menu-item').forEach(m => m.classList.remove('open')));
    document.querySelectorAll('.menu-option').forEach(opt => {
      opt.onclick = () => {
        const a = opt.dataset.action;
        if (a === 'new-game') showNewGameModal();
        else if (a === 'load-save') loadGame();
        else if (a === 'save-game') saveGame();
        else if (a === 'export-save') exportSave();
        else if (a === 'import-save') document.getElementById('import-file-input').click();
        else if (a === 'show-splash') showSplash();
        else if (a === 'view-event') showNewTurnEventModal(state.lastEvent || { id: '8' });
        else if (a === 'view-production') showProductionModal(curNationId());
        else if (a === 'view-scores') showScoresModal();
        else if (a === 'view-deployment') showDeploymentModal();
        else if (a === 'view-units') showUnitListModal();
        else if (a === 'center-capital') { centerOnCapital(curNationId()); renderAll(); }
        else if (a === 'toggle-music') { state.options.music = !state.options.music; syncAudioUI(); }
        else if (a === 'toggle-sound') { state.options.sound = !state.options.sound; syncAudioUI(); }
        else if (a === 'toggle-drag') { state.options.dragScroll = !state.options.dragScroll; syncAudioUI(); }
        else if (a === 'toggle-autoreserve') { state.options.autoReserve = !state.options.autoReserve; syncAudioUI(); setMsg(state.options.autoReserve ? 'Auto-Reserve at destination ON.' : 'Auto-Reserve at destination OFF.'); }
        else if (a === 'toggle-auto') { state.options.autoScroll = !state.options.autoScroll; syncAudioUI(); }
        else if (a === 'help-rules') showHelpModal('rules');
        else if (a === 'help-ai') showHelpModal('ai');
        else if (a === 'help-keys') showHelpModal('keys');
        else if (a === 'help-about') showAboutModal();
      };
    });

    document.getElementById('import-file-input').onchange = (e) => {
      const f = e.target.files[0]; if (!f) return;
      const r = new FileReader();
      r.onload = () => { state = JSON.parse(r.result); rebuildTileIndex(); buildBoardDOM(); renderAll(); };
      r.readAsText(f); e.target.value = '';
    };

    document.getElementById('btn-music').onclick = () => { state.options.music = !state.options.music; syncAudioUI(); };
    document.getElementById('btn-sound').onclick = () => { state.options.sound = !state.options.sound; syncAudioUI(); };
    document.getElementById('btn-auto').onclick = () => {
      state.options.autoReserve = !state.options.autoReserve;
      syncAudioUI();
      setMsg(state.options.autoReserve ? 'Auto-Reserve at destination ON.' : 'Auto-Reserve at destination OFF.');
    };
    document.getElementById('btn-help').onclick = showHelpModal;
    document.getElementById('minimap-wrap').onclick = (e) => {
      const r = e.currentTarget.getBoundingClientRect();
      const fx = (e.clientX - r.left) / r.width;
      const fy = (e.clientY - r.top) / r.height;
      const sc = document.getElementById('map-scroll');
      sc.scrollLeft = Math.max(0, fx * D.boardWidth * zoom - sc.clientWidth / 2);
      sc.scrollTop = Math.max(0, fy * D.boardHeight * zoom - sc.clientHeight / 2);
      renderMinimap();
    };
    const syncWrapArrows = () => {
      const bl = document.getElementById('btn-wrap-left');
      const br = document.getElementById('btn-wrap-right');
      if (!bl || !br) return;
      // Seamless wrap connects left & right edges directly; hide jump arrows while active
      bl.classList.remove('visible');
      br.classList.remove('visible');
    };
    document.getElementById('map-scroll').addEventListener('scroll', () => { wrapScrollIfNeeded(); renderMinimap(); syncWrapArrows(); });
    window.addEventListener('resize', () => { setZoom(zoom); renderMinimap(); syncWrapArrows(); });
    document.getElementById('btn-wrap-left').onclick = () => {
      const scEl = document.getElementById('map-scroll');
      scEl.scrollLeft = Math.max(0, scEl.scrollWidth - scEl.clientWidth);
      syncWrapArrows(); renderMinimap();
    };
    document.getElementById('btn-wrap-right').onclick = () => {
      const scEl = document.getElementById('map-scroll');
      scEl.scrollLeft = 0;
      syncWrapArrows(); renderMinimap();
    };
    document.getElementById('btn-zoom-out').onclick = () => { setZoom(zoom - 0.15); renderMinimap(); syncWrapArrows(); };
    document.getElementById('btn-zoom-in').onclick = () => { setZoom(zoom + 0.15); renderMinimap(); syncWrapArrows(); };
    document.getElementById('btn-zoom-half').onclick = () => { setZoom(0.5); renderMinimap(); syncWrapArrows(); };
    document.getElementById('btn-zoom-1x').onclick = () => { setZoom(1.0); renderMinimap(); syncWrapArrows(); };
    document.getElementById('btn-zoom-fit').onclick = () => {
      const scEl = document.getElementById('map-scroll');
      setZoom(Math.min(scEl.clientWidth / D.boardWidth, scEl.clientHeight / D.boardHeight));
      renderMinimap(); syncWrapArrows();
    };

    const sc = document.getElementById('map-scroll');
    sc.addEventListener('dragstart', (e) => e.preventDefault());
    sc.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = sc.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const prevZoom = zoom;
      const wx = (sc.scrollLeft + mx) / prevZoom;
      const wy = (sc.scrollTop + my) / prevZoom;
      // Smooth proportional zoom supporting both mouse wheel & trackpad pinch
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const factor = Math.exp(-delta * (e.ctrlKey ? 0.008 : 0.0018));
      const nextZoom = Math.max(0.3, Math.min(1.5, prevZoom * factor));
      if (Math.abs(nextZoom - prevZoom) < 0.001) return;
      setZoom(nextZoom);
      sc.scrollLeft = Math.max(0, wx * nextZoom - mx);
      sc.scrollTop = Math.max(0, wy * nextZoom - my);
      renderMinimap();
    }, { passive: false });
    sc.addEventListener('mousedown', (e) => {
      if (!state.options.dragScroll || e.button !== 0) return;
      e.preventDefault();
      dragState = { active: true, moved: false, sx: e.clientX, sy: e.clientY, sl: sc.scrollLeft, st: sc.scrollTop };
      sc.classList.add('dragging');
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragState.active) return;
      const dx = e.clientX - dragState.sx, dy = e.clientY - dragState.sy;
      if (Math.abs(dx) > 4 || Math.abs(dy) > 4) dragState.moved = true;
      sc.scrollLeft = dragState.sl - dx; sc.scrollTop = dragState.st - dy;
    });
    window.addEventListener('mouseup', () => { dragState.active = false; sc.classList.remove('dragging'); });

    document.addEventListener('pointerdown', () => {
      if (!bgmStarted && state?.options.music && bgm?.paused) syncAudioUI();
    }, { once: true });

    // Command bar buttons
    document.getElementById('btn-build-units').onclick = showBuildUnitsModal;
    document.getElementById('btn-build-fac').onclick = () => {
      const t = tileByCode[selectedCode], n = curNation();
      if (!t || t.nation !== n.id || n.resources < 8) return;
      // Verified in winwar2.exe seg6:0x371c (new factory cannot produce until next turn)
      n.resources -= 8; t.factories++; t.unitsBuilt++; playSfx('goodmov'); setMsg(`Built Factory in ${t.name} (operational next turn).`); renderAll();
    };
    document.getElementById('btn-build-aa').onclick = () => {
      const t = tileByCode[selectedCode], n = curNation();
      if (!t || t.nation !== n.id || n.resources < 4) return;
      n.resources -= 4; t.aaGuns++; playSfx('goodmov'); setMsg(`Built AA Gun in ${t.name}.`); renderAll();
    };
    document.getElementById('btn-build-strip').onclick = () => {
      const t = tileByCode[selectedCode], n = curNation();
      if (!t || t.nation !== n.id || n.resources < 4) return;
      n.resources -= 4; t.airStrips++; playSfx('goodmov'); setMsg(`Built Air Strip in ${t.name}.`); renderAll();
    };
    document.getElementById('btn-act-res').onclick = showActResModal;
    document.getElementById('btn-swap').onclick = () => {
      const t = tileByCode[selectedCode]; if (!t) return;
      const nid = curNationId();
      t.units.forEach(u => { if (u.nation === nid) u.active = !u.active; });
      renderAll();
    };
    const setClassActive = (cls, val) => {
      const t = tileByCode[selectedCode]; if (!t) return;
      const nid = curNationId();
      let skipped = 0;
      t.units.forEach(u => {
        if (u.nation !== nid || (cls && UNITS[u.code].cls !== cls)) return;
        if (val) {
          if (u.move >= 1) {
            u.active = true;
          } else {
            u.active = false;
            skipped += u.count;
          }
        } else {
          u.active = false;
        }
      });
      if (val && skipped > 0) {
        setMsg(`Excluded ${skipped} unit(s) with M:0 (left in Reserve).`);
      }
      renderAll();
    };
    document.getElementById('btn-act-all').onclick = () => setClassActive(null, true);
    document.getElementById('btn-res-all').onclick = () => setClassActive(null, false);
    document.getElementById('btn-only-land').onclick = () => setClassActive('land', true);
    document.getElementById('btn-only-air').onclick = () => setClassActive('air', true);
    document.getElementById('btn-only-sea').onclick = () => setClassActive('sea', true);
    document.getElementById('btn-res-land').onclick = () => setClassActive('land', false);
    document.getElementById('btn-res-air').onclick = () => setClassActive('air', false);
    document.getElementById('btn-res-sea').onclick = () => setClassActive('sea', false);
    document.getElementById('btn-system').onclick = showSplash;
    document.getElementById('btn-unit-list').onclick = () => showUnitListModal();
    document.getElementById('btn-deploy').onclick = showDeploymentModal;
    document.getElementById('btn-grant').onclick = showGrantModal;
    document.getElementById('btn-atom-res').onclick = doAtomicResearch;
    document.getElementById('btn-bomb').onclick = doStrategicBomb;
    document.getElementById('btn-abomb').onclick = doAtomicBomb;
    document.getElementById('btn-bombard').onclick = () => {
      if (actionMode === 'bombard') { actionMode = null; setMsg('Cancelled.'); renderAll(); return; }
      const src = tileByCode[selectedCode];
      const nid = curNationId();
      if (!src || src.kind !== 'sea') { showToast('Select a sea zone containing your Battleships first.'); return; }
      const targets = src.adjacent
        .map(c => tileByCode[c])
        .filter(t => t && t.kind === 'land' && enemyUnitsOf(t, nid).some(u => UNITS[u.code].cls === 'land'));
      if (!targets.length) {
        showToast('No adjacent enemy land zone with enemy land units to bombard from ' + src.code + '.');
        return;
      }
      actionMode = 'bombard';
      setMsg(`Click a gold-highlighted enemy land zone (${targets.map(t => t.name).join(', ')}) to Shore Bombard!`);
      renderAll();
    };
    // Verified in winwar2.exe seg6:0x227a & seg6:0x3586: Air Strike & Kamikaze only fire IN THE SAME CELL
    document.getElementById('btn-air-strike').onclick = () => {
      const sel = tileByCode[selectedCode];
      if (!sel) return;
      executeAirStrikeInPlace(sel, { kamikaze: false });
    };
    document.getElementById('btn-kamikaze').onclick = () => {
      const sel = tileByCode[selectedCode];
      if (!sel) return;
      executeAirStrikeInPlace(sel, { kamikaze: true });
    };
    document.getElementById('btn-prod').onclick = () => showProductionModal(curNationId());
    document.getElementById('btn-scores').onclick = showScoresModal;
    document.getElementById('btn-end-turn').onclick = endTurn;
    document.getElementById('modal-close-x').onclick = closeModal;
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const modalOpen = !document.getElementById('modal-backdrop').classList.contains('hidden');
        if (modalOpen) {
          closeModal();
        } else {
          actionMode = null;
          selectedCode = null;
          setMsg('Selection cleared.');
          renderAll();
        }
        return;
      }
      const modalOpen = !document.getElementById('modal-backdrop').classList.contains('hidden');
      if (modalOpen) {
        if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') {
          const okBtn = document.querySelector('#modal-footer .win-btn.primary') || document.querySelector('#modal-body .win-btn.primary');
          if (okBtn) okBtn.click();
        } else if (!e.ctrlKey && !e.metaKey && !e.altKey && !['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) {
          const mk = e.key.toLowerCase();
          if (mk === 'a') {
            const bfAct = document.getElementById('bf-act');
            if (bfAct) { e.preventDefault(); bfAct.click(); }
          } else if (mk === 'r') {
            const bfRes = document.getElementById('bf-res');
            if (bfRes) { e.preventDefault(); bfRes.click(); }
          }
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      const k = e.key.toLowerCase();
      const tbKeyMap = {
        q: 'btn-act-res',
        w: 'btn-act-all',
        e: 'btn-only-land',
        r: 'btn-only-air',
        t: 'btn-only-sea',
        a: 'btn-swap',
        s: 'btn-res-all',
        d: 'btn-res-land',
        f: 'btn-res-air',
        g: 'btn-res-sea',
        b: 'btn-build-units',
      };
      if (tbKeyMap[k]) {
        const b = document.getElementById(tbKeyMap[k]);
        if (b && !b.disabled) { e.preventDefault(); b.click(); }
      }
    });
  }

  window.addEventListener('DOMContentLoaded', () => {
    initAudio();
    state = makeInitialState({ humans: { GER: true } });
    rebuildTileIndex();
    buildBoardDOM();
    runProduction('GER');
    wireUI();
    setZoom(0.6);
    centerOnCapital('GER');
    renderAll();
    showSplash();
  });
})();
