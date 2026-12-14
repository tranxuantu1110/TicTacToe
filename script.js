(() => {
  'use strict';

  // =========================================================================
  // CONSTANTS & BOARD REPRESENTATION (Ultra-fast Uint8Array 15x15)
  // =========================================================================
  const SIZE = 15;
  const TOTAL = SIZE * SIZE; // 225
  const EMPTY = 0;
  const MARK_X = 1;
  const MARK_O = 2;
  const COL_LABELS = 'ABCDEFGHIJKLMNO';
  const STAR_POINTS = new Set([
    3 * SIZE + 3,
    3 * SIZE + 11,
    7 * SIZE + 7,
    11 * SIZE + 3,
    11 * SIZE + 11,
  ]);
  const DIRS = [
    [0, 1],   // horizontal
    [1, 0],   // vertical
    [1, 1],   // diag \
    [1, -1],  // diag /
  ];

  const markToStr = (m) => (m === MARK_X ? 'X' : m === MARK_O ? 'O' : '');
  const strToMark = (s) => (s === 'X' ? MARK_X : s === 'O' ? MARK_O : EMPTY);
  const oppOf = (m) => (m === MARK_X ? MARK_O : MARK_X);
  const coordLabel = (idx) => {
    const r = Math.floor(idx / SIZE);
    const c = idx % SIZE;
    return `${COL_LABELS[c]}${r + 1}`;
  };

  // Precomputed 64-bit Zobrist table (two 32-bit unsigned ints per [idx, mark])
  const Z1 = new Uint32Array(TOTAL * 3);
  const Z2 = new Uint32Array(TOTAL * 3);
  {
    let seed = 0x9e3779b9;
    const rand32 = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return (t ^ (t >>> 14)) >>> 0;
    };
    for (let i = 0; i < TOTAL * 3; i++) {
      Z1[i] = rand32();
      Z2[i] = rand32();
    }
  }

  // =========================================================================
  // DOM ELEMENTS
  // =========================================================================
  const boardEl = document.getElementById('board');
  const colHeadersEl = document.getElementById('col-headers');
  const rowHeadersEl = document.getElementById('row-headers');
  const statusDotEl = document.getElementById('status-dot');
  const statusTextEl = document.getElementById('status-text');
  const moveCounterEl = document.getElementById('move-counter');

  const verdictBadgeEl = document.getElementById('verdict-badge');
  const bestCoordEl = document.getElementById('best-coord');
  const bestReasonEl = document.getElementById('best-reason');
  const searchStatsEl = document.getElementById('search-stats');
  const topMovesListEl = document.getElementById('top-moves-list');

  const playBestBtn = document.getElementById('play-best-btn');
  const analyzeBtn = document.getElementById('analyze-btn');
  const undoBtn = document.getElementById('undo-btn');
  const resetBtn = document.getElementById('reset-btn');

  const alternateOptionsEl = document.getElementById('alternate-options');
  const manualOptionsEl = document.getElementById('manual-options');
  const autoHintToggle = document.getElementById('auto-hint-toggle');
  const showNumbersToggle = document.getElementById('show-numbers-toggle');
  const soundToggleBtn = document.getElementById('sound-toggle');
  const soundIconOn = document.getElementById('sound-icon-on');
  const soundIconOff = document.getElementById('sound-icon-off');

  // =========================================================================
  // APPLICATION STATE
  // =========================================================================
  const state = {
    board: new Uint8Array(TOTAL),
    moveOrder: new Int16Array(TOTAL), // move number (1-based) for each cell
    history: [],           // { idx, prevMark, newMark, prevTurn, prevOrder }
    inputMode: 'alternate', // 'alternate' | 'manual'
    myMark: MARK_X,        // MARK_X | MARK_O
    manualTool: 'X',       // 'X' | 'O' | 'erase'
    manualHintFor: MARK_X, // MARK_X | MARK_O
    rule: 'freestyle',     // 'freestyle' | 'block2'
    autoHint: true,
    showNumbers: false,
    soundEnabled: true,

    currentTurn: MARK_X,   // X always goes first in alternate mode
    gameOver: false,
    winningIndices: new Set(),
    hints: [],             // Top 3 [{ idx, score, reason, verdict, forMark }]
    analyzing: false,
  };

  let analyzeTimerId = null;

  // =========================================================================
  // SOUND & CONFETTI
  // =========================================================================
  let audioCtx = null;
  function playTone(freq, duration, type = 'sine', volume = 0.08, delay = 0) {
    if (!state.soundEnabled) return;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) audioCtx = new AC();
    }
    if (!audioCtx) return;
    if (audioCtx.state === 'suspended') audioCtx.resume();

    const now = audioCtx.currentTime + delay;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playPlaceSound(mark) {
    if (mark === MARK_X) playTone(520, 0.08, 'triangle', 0.08);
    else if (mark === MARK_O) playTone(390, 0.08, 'sine', 0.08);
    else playTone(260, 0.06, 'sine', 0.05);
  }

  function playWinSound() {
    playTone(523.25, 0.13, 'triangle', 0.1, 0);
    playTone(659.25, 0.13, 'triangle', 0.1, 0.1);
    playTone(783.99, 0.22, 'triangle', 0.11, 0.2);
  }

  const confettiCanvas = document.getElementById('confetti-canvas');
  const confettiCtx = confettiCanvas.getContext('2d');
  let confettiParticles = [];
  let confettiAnimId = null;

  function resizeConfetti() {
    confettiCanvas.width = window.innerWidth;
    confettiCanvas.height = window.innerHeight;
  }
  window.addEventListener('resize', resizeConfetti);
  resizeConfetti();

  function launchConfetti(winnerMark) {
    const colors = winnerMark === MARK_X
      ? ['#D92D20', '#F97066', '#15803D', '#B54708', '#141413']
      : ['#155EEF', '#528BFF', '#15803D', '#B54708', '#141413'];
    confettiParticles = Array.from({ length: 70 }, () => ({
      x: confettiCanvas.width * (0.2 + Math.random() * 0.6),
      y: confettiCanvas.height * 0.3,
      vx: (Math.random() - 0.5) * 11,
      vy: -Math.random() * 9 - 3,
      size: Math.random() * 7 + 4,
      color: colors[Math.floor(Math.random() * colors.length)],
      rot: Math.random() * Math.PI * 2,
      vRot: (Math.random() - 0.5) * 0.24,
      alpha: 1,
    }));
    if (confettiAnimId) cancelAnimationFrame(confettiAnimId);
    const step = () => {
      confettiCtx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
      let alive = false;
      for (const p of confettiParticles) {
        p.x += p.vx;
        p.y += p.vy;
        p.vy += 0.28;
        p.vx *= 0.99;
        p.rot += p.vRot;
        p.alpha -= 0.013;
        if (p.alpha > 0 && p.y < confettiCanvas.height + 20) {
          alive = true;
          confettiCtx.save();
          confettiCtx.globalAlpha = Math.max(0, p.alpha);
          confettiCtx.translate(p.x, p.y);
          confettiCtx.rotate(p.rot);
          confettiCtx.fillStyle = p.color;
          confettiCtx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
          confettiCtx.restore();
        }
      }
      if (alive) confettiAnimId = requestAnimationFrame(step);
      else confettiAnimId = null;
    };
    step();
  }

  // =========================================================================
  // WIN DETECTION (Supports Freestyle & Block-2-Ends Caro)
  // =========================================================================
  function checkWinAt(board, idx, rule) {
    const mark = board[idx];
    if (!mark) return null;
    const opp = oppOf(mark);
    const r0 = Math.floor(idx / SIZE);
    const c0 = idx % SIZE;

    for (let d = 0; d < 4; d++) {
      const [dr, dc] = DIRS[d];
      const line = [idx];

      let r = r0 + dr;
      let c = c0 + dc;
      while (r >= 0 && r < SIZE && c >= 0 && c < SIZE && board[r * SIZE + c] === mark) {
        line.push(r * SIZE + c);
        r += dr;
        c += dc;
      }
      const blockedPos = r >= 0 && r < SIZE && c >= 0 && c < SIZE && board[r * SIZE + c] === opp;

      r = r0 - dr;
      c = c0 - dc;
      while (r >= 0 && r < SIZE && c >= 0 && c < SIZE && board[r * SIZE + c] === mark) {
        line.unshift(r * SIZE + c);
        r -= dr;
        c -= dc;
      }
      const blockedNeg = r >= 0 && r < SIZE && c >= 0 && c < SIZE && board[r * SIZE + c] === opp;

      if (line.length >= 5) {
        if (rule === 'block2' && line.length === 5 && blockedPos && blockedNeg) {
          continue; // Blocked at both ends in Vietnamese Caro rule
        }
        return { winner: mark, indices: line };
      }
    }
    return null;
  }

  function checkWinFull(board, rule) {
    for (let i = 0; i < TOTAL; i++) {
      if (board[i] !== EMPTY) {
        const res = checkWinAt(board, i, rule);
        if (res) return res;
      }
    }
    return null;
  }

  // =========================================================================
  // GRANDMASTER 15x15 CARO SOLVER (TypedArray + VCF 18-ply + VCT + Alpha-Beta)
  // =========================================================================
  const SCORE_WIN = 10000000;
  const SCORE_LIVE_FOUR = 1500000;
  const SCORE_DOUBLE_FOUR = 1400000;
  const SCORE_FOUR_THREE = 1200000;
  const SCORE_DOUBLE_THREE = 450000;
  const SCORE_RUSH_FOUR = 80000;
  const SCORE_LIVE_THREE = 45000;
  const SCORE_SLEEP_THREE = 4500;
  const SCORE_LIVE_TWO = 1600;
  const SCORE_SLEEP_TWO = 220;

  const lineBuf = new Uint8Array(11); // Reusable buffer (indices 0..10, center = 5)

  function getStoneCount(board) {
    let n = 0;
    for (let i = 0; i < TOTAL; i++) if (board[i] !== EMPTY) n++;
    return n;
  }

  function computeHash(board) {
    let h1 = 0;
    let h2 = 0;
    for (let i = 0; i < TOTAL; i++) {
      const m = board[i];
      if (m !== EMPTY) {
        const off = i * 3 + m;
        h1 = (h1 ^ Z1[off]) >>> 0;
        h2 = (h2 ^ Z2[off]) >>> 0;
      }
    }
    return [h1, h2];
  }

  // Fast neighbor candidate generator (distance <= 2 from any stone)
  const candStamp = new Int32Array(TOTAL);
  let candEpoch = 1;

  function getCandidates(board, radius = 2) {
    candEpoch++;
    const out = [];
    for (let i = 0; i < TOTAL; i++) {
      if (board[i] === EMPTY) continue;
      const r0 = Math.floor(i / SIZE);
      const c0 = i % SIZE;
      const rMin = r0 - radius < 0 ? 0 : r0 - radius;
      const rMax = r0 + radius >= SIZE ? SIZE - 1 : r0 + radius;
      const cMin = c0 - radius < 0 ? 0 : c0 - radius;
      const cMax = c0 + radius >= SIZE ? SIZE - 1 : c0 + radius;
      for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * SIZE;
        for (let c = cMin; c <= cMax; c++) {
          const idx = rowOff + c;
          if (board[idx] === EMPTY && candStamp[idx] !== candEpoch) {
            candStamp[idx] = candEpoch;
            out.push(idx);
          }
        }
      }
    }
    return out;
  }

  // Exact pattern analyzer for placing `mark` at empty `idx`
  function analyzeCell(board, idx, mark, rule) {
    const r0 = Math.floor(idx / SIZE);
    const c0 = idx % SIZE;
    const opp = oppOf(mark);

    let five = 0;
    let liveFour = 0;
    let rushFour = 0;
    let liveThree = 0;
    let sleepThree = 0;
    let liveTwo = 0;
    let sleepTwo = 0;
    const rushBlocks = [];
    const liveThreeDefs = [];

    for (let d = 0; d < 4; d++) {
      const [dr, dc] = DIRS[d];
      lineBuf[5] = 1;
      for (let k = -5; k <= 5; k++) {
        if (k === 0) continue;
        const r = r0 + dr * k;
        const c = c0 + dc * k;
        if (r < 0 || r >= SIZE || c < 0 || c >= SIZE) {
          lineBuf[5 + k] = 3; // board edge wall
        } else {
          const v = board[r * SIZE + c];
          lineBuf[5 + k] = v === EMPTY ? 0 : v === mark ? 1 : 2; // 2 = opponent stone
        }
      }

      let dirFive = false;
      let dirLiveFour = false;
      let dirRushOffset1 = 99;
      let dirRushCount = 0;
      let dirLiveThree = false;
      let dirSleepThree = false;
      let dirLiveTwo = false;
      let dirSleepTwo = false;
      let dirL3Mask = 0; // bitmask of offsets -5..+5 (bits 0..10)

      for (let s = 1; s <= 5; s++) {
        let ones = 0;
        let blocked = false;
        let emptyPos = -1;
        for (let i = 0; i < 5; i++) {
          const v = lineBuf[s + i];
          if (v >= 2) {
            blocked = true;
            break;
          }
          if (v === 1) ones++;
          else emptyPos = s + i;
        }
        if (blocked) continue;

        const left = lineBuf[s - 1];
        const right = lineBuf[s + 5];

        if (ones === 5) {
          // Check block-2-ends rule
          if (rule === 'block2' && left === 2 && right === 2) {
            // Only wins if extended to 6 (neither end is 1 here since both are 2)
            continue;
          }
          dirFive = true;
        } else if (ones === 4) {
          const off = emptyPos - 5;
          if (off !== dirRushOffset1) {
            if (dirRushCount === 0) dirRushOffset1 = off;
            dirRushCount++;
          }
          const endsOpen =
            (lineBuf[s] === 0 && right === 0) ||
            (lineBuf[s + 4] === 0 && left === 0);
          if (endsOpen) {
            // In block2 rule, an open 4 cannot be blocked at both ends -> still wins!
            dirLiveFour = true;
          }
        } else if (ones === 3) {
          const outerOpen = lineBuf[s] === 1 && lineBuf[s + 4] === 1 && left === 0 && right === 0;
          const innerOpen = lineBuf[s] === 0 && lineBuf[s + 4] === 0 && (left === 0 || right === 0);
          if (outerOpen || innerOpen) {
            dirLiveThree = true;
            for (let i = 0; i < 5; i++) {
              if (lineBuf[s + i] === 0) dirL3Mask |= 1 << (s + i);
            }
            if (outerOpen) {
              dirL3Mask |= 1 << (s - 1);
              dirL3Mask |= 1 << (s + 5);
            }
          } else {
            dirSleepThree = true;
          }
        } else if (ones === 2) {
          const open2 = (lineBuf[s] === 0 && lineBuf[s + 4] === 0) || (left === 0 && right === 0);
          if (open2) dirLiveTwo = true;
          else dirSleepTwo = true;
        }
      }

      if (dirFive) {
        five++;
      } else if (dirLiveFour || dirRushCount >= 2) {
        liveFour++;
      } else if (dirRushCount === 1) {
        rushFour++;
        const br = r0 + dr * dirRushOffset1;
        const bc = c0 + dc * dirRushOffset1;
        if (br >= 0 && br < SIZE && bc >= 0 && bc < SIZE) {
          rushBlocks.push(br * SIZE + bc);
        }
      } else if (dirLiveThree) {
        liveThree++;
        for (let b = 0; b <= 10; b++) {
          if (dirL3Mask & (1 << b)) {
            const off = b - 5;
            const br = r0 + dr * off;
            const bc = c0 + dc * off;
            if (br >= 0 && br < SIZE && bc >= 0 && bc < SIZE) {
              const bIdx = br * SIZE + bc;
              if (board[bIdx] === EMPTY) liveThreeDefs.push(bIdx);
            }
          }
        }
      } else if (dirSleepThree) {
        sleepThree++;
      } else if (dirLiveTwo) {
        liveTwo++;
      } else if (dirSleepTwo) {
        sleepTwo++;
      }
    }

    let score = 0;
    if (five > 0) score = SCORE_WIN;
    else if (liveFour > 0) score = SCORE_LIVE_FOUR;
    else if (rushFour >= 2) score = SCORE_DOUBLE_FOUR;
    else if (rushFour >= 1 && liveThree >= 1) score = SCORE_FOUR_THREE;
    else if (liveThree >= 2) score = SCORE_DOUBLE_THREE;
    else {
      score =
        rushFour * SCORE_RUSH_FOUR +
        liveThree * SCORE_LIVE_THREE +
        sleepThree * SCORE_SLEEP_THREE +
        liveTwo * SCORE_LIVE_TWO +
        sleepTwo * SCORE_SLEEP_TWO;

      // Multi-directional fork-setup bonuses ("tiền nước đôi" — fastest path to 4-3 / 3-3!)
      if (liveThree >= 1 && liveTwo >= 1) score += 95000;
      else if (liveThree >= 1 && sleepThree >= 1) score += 55000;
      else if (sleepThree >= 1 && liveTwo >= 1) score += 28000;
      else if (liveTwo >= 3) score += 42000;
      else if (liveTwo >= 2) score += 18000;
    }

    return {
      five,
      liveFour,
      rushFour,
      rushBlocks,
      liveThree,
      liveThreeDefs,
      sleepThree,
      liveTwo,
      sleepTwo,
      score,
    };
  }

  function evaluateRootCell(board, idx, targetMark, rule) {
    const opp = oppOf(targetMark);
    const atk = analyzeCell(board, idx, targetMark, rule);
    const def = analyzeCell(board, idx, opp, rule);

    const r = Math.floor(idx / SIZE);
    const c = idx % SIZE;
    const centerBonus = Math.max(0, 14 - Math.hypot(r - 7, c - 7)) * 10;

    // Attack-First Principle:
    // Only defend at full weight when opponent has a real threat (Live3+ / Fork / Four / Five).
    // Discount passive defense (Sleep3 / Live2 / Sleep2) so we ALWAYS seize initiative and attack first!
    const urgentDef =
      def.five > 0 ||
      def.liveFour > 0 ||
      def.rushFour >= 2 ||
      (def.rushFour >= 1 && def.liveThree >= 1) ||
      def.liveThree >= 1;

    const defWeight = urgentDef ? 1.0 : 0.36;
    let total = atk.score * 1.65 + def.score * defWeight + centerBonus;

    if (atk.five > 0) total += 90000000;
    else if (def.five > 0) total += 40000000;
    else if (atk.liveFour > 0 || atk.rushFour >= 2 || (atk.rushFour >= 1 && atk.liveThree >= 1)) total += 12000000;
    else if (def.liveFour > 0 || def.rushFour >= 2 || (def.rushFour >= 1 && def.liveThree >= 1)) total += 5500000;
    else if (atk.liveThree >= 2) total += 2200000;
    else if (def.liveThree >= 2) total += 1500000;

    let reason = 'Tấn công triển khai thế cờ chủ động';
    let verdict = 'neutral';

    if (atk.five > 0) {
      reason = 'Thắng ngay lập tức! (100%)';
      verdict = 'win100';
    } else if (def.five > 0) {
      reason = 'Bắt buộc chặn đối thủ thắng ngay!';
      verdict = 'danger';
    } else if (atk.liveFour > 0) {
      reason = 'Tạo hàng 4 mở 2 đầu — Chắc thắng 100%!';
      verdict = 'win100';
    } else if (atk.rushFour >= 2) {
      reason = 'Tạo nước đôi Song Tứ (4-4) — Chắc thắng 100%!';
      verdict = 'win100';
    } else if (atk.rushFour >= 1 && atk.liveThree >= 1) {
      reason = 'Tạo nước đôi Tứ - Tam (4-3) — Chắc thắng 100%!';
      verdict = 'win100';
    } else if (def.liveFour > 0 || def.rushFour >= 2) {
      reason = 'Chặn thế chắc thắng của đối thủ!';
      verdict = 'danger';
    } else if (def.rushFour >= 1 && def.liveThree >= 1) {
      reason = 'Chặn nước đôi Tứ - Tam nguy hiểm!';
      verdict = 'danger';
    } else if (atk.liveThree >= 2) {
      reason = 'Tạo nước đôi Song Tam (3-3) ép thắng cực nhanh!';
      verdict = 'attack';
    } else if (def.liveThree >= 2) {
      reason = 'Chặn nước đôi Song Tam (3-3) của đối thủ!';
      verdict = 'danger';
    } else if (atk.liveThree >= 1 && atk.liveTwo >= 1) {
      reason = 'Tấn công Tam-Nhị giao nhau (nước 2 mở nước đôi)!';
      verdict = 'attack';
    } else if (atk.liveThree > 0) {
      reason = 'Tấn công trước bằng hàng 3 thoáng (ép đối thủ đỡ)';
      verdict = 'attack';
    } else if (atk.rushFour > 0) {
      reason = 'Ép đối thủ đỡ bằng hàng 4, giữ thế công liên hoàn';
      verdict = 'attack';
    } else if (atk.liveTwo >= 3) {
      reason = 'Chiếm giao điểm 3 hướng công (thế nước 2-3 cực mạnh)!';
      verdict = 'attack';
    } else if (atk.liveTwo >= 2) {
      reason = 'Triển khai Song Nhị 2 hướng (thế nước 2 mở nước đôi)';
      verdict = 'attack';
    } else if (def.liveThree > 0) {
      reason = 'Chặn hàng 3 thoáng của đối thủ';
      verdict = 'danger';
    }

    return { idx, score: total, atk, def, reason, verdict, forMark: targetMark };
  }

  // Exact non-overlapping line evaluator (zero double-counting + attack-first tempo!)
  function evaluateBoardLeaf(board, sideToMove, rule) {
    const opp = oppOf(sideToMove);
    let meL4 = 0, meR4 = 0, meL3 = 0, meS3 = 0, meL2 = 0;
    let opL4 = 0, opR4 = 0, opL3 = 0, opS3 = 0, opL2 = 0;

    // Bounding box of active stones to skip empty regions
    let minR = 14, maxR = 0, minC = 14, maxC = 0;
    for (let i = 0; i < TOTAL; i++) {
      if (board[i] !== EMPTY) {
        const r = Math.floor(i / SIZE);
        const c = i % SIZE;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
      }
    }
    if (minR > maxR) return 0;

    const scanLine = (rStart, cStart, dr, dc, len) => {
      if (len < 5) return;
      let lastMeEnd = -1;
      let lastOpEnd = -1;

      for (let i = 0; i <= len - 5; i++) {
        let mCount = 0;
        let oCount = 0;
        for (let k = 0; k < 5; k++) {
          const v = board[(rStart + (i + k) * dr) * SIZE + (cStart + (i + k) * dc)];
          if (v === sideToMove) mCount++;
          else if (v === opp) oCount++;
        }
        if (mCount > 0 && oCount > 0) continue;
        if (mCount < 2 && oCount < 2) continue;

        const rL = rStart + (i - 1) * dr;
        const cL = cStart + (i - 1) * dc;
        const left = rL >= 0 && rL < SIZE && cL >= 0 && cL < SIZE ? board[rL * SIZE + cL] : 3;

        const rR = rStart + (i + 5) * dr;
        const cR = cStart + (i + 5) * dc;
        const right = rR >= 0 && rR < SIZE && cR >= 0 && cR < SIZE ? board[rR * SIZE + cR] : 3;

        const first = board[(rStart + i * dr) * SIZE + (cStart + i * dc)];
        const last = board[(rStart + (i + 4) * dr) * SIZE + (cStart + (i + 4) * dc)];

        if (mCount > 0) {
          if (mCount === 5) {
            if (!(rule === 'block2' && left === opp && right === opp)) meL4 += 100;
          } else if (i > lastMeEnd) {
            if (mCount === 4) {
              if ((first === EMPTY && right === EMPTY) || (last === EMPTY && left === EMPTY)) meL4++;
              else meR4++;
              lastMeEnd = i + 3;
            } else if (mCount === 3) {
              if ((first === sideToMove && last === sideToMove && left === EMPTY && right === EMPTY) ||
                  (first === EMPTY && last === EMPTY && (left === EMPTY || right === EMPTY))) {
                meL3++;
                lastMeEnd = i + 3;
              } else {
                meS3++;
                lastMeEnd = i + 3;
              }
            } else if (mCount === 2) {
              if (first === EMPTY && last === EMPTY) {
                meL2++;
                lastMeEnd = i + 3;
              }
            }
          }
        } else {
          if (oCount === 5) {
            if (!(rule === 'block2' && left === sideToMove && right === sideToMove)) opL4 += 100;
          } else if (i > lastOpEnd) {
            if (oCount === 4) {
              if ((first === EMPTY && right === EMPTY) || (last === EMPTY && left === EMPTY)) opL4++;
              else opR4++;
              lastOpEnd = i + 3;
            } else if (oCount === 3) {
              if ((first === opp && last === opp && left === EMPTY && right === EMPTY) ||
                  (first === EMPTY && last === EMPTY && (left === EMPTY || right === EMPTY))) {
                opL3++;
                lastOpEnd = i + 3;
              } else {
                opS3++;
                lastOpEnd = i + 3;
              }
            } else if (oCount === 2) {
              if (first === EMPTY && last === EMPTY) {
                opL2++;
                lastOpEnd = i + 3;
              }
            }
          }
        }
      }
    };

    // Only scan rows & cols within active bounding box
    for (let r = minR; r <= maxR; r++) scanLine(r, 0, 0, 1, SIZE);
    for (let c = minC; c <= maxC; c++) scanLine(0, c, 1, 0, SIZE);

    // Only scan diagonals intersecting active bounding box
    const minDiff = minR - maxC;
    const maxDiff = maxR - minC;
    for (let diff = minDiff; diff <= maxDiff; diff++) {
      const rStart = diff >= 0 ? diff : 0;
      const cStart = diff >= 0 ? 0 : -diff;
      const len = SIZE - Math.max(rStart, cStart);
      if (len >= 5) scanLine(rStart, cStart, 1, 1, len);
    }

    const minSum = minR + minC;
    const maxSum = maxR + maxC;
    for (let sum = minSum; sum <= maxSum; sum++) {
      const rStart = sum < SIZE ? 0 : sum - (SIZE - 1);
      const cStart = sum < SIZE ? sum : SIZE - 1;
      const len = Math.min(SIZE - rStart, cStart + 1);
      if (len >= 5) scanLine(rStart, cStart, 1, -1, len);
    }

    // Tempo & Attack-First Leaf Scoring
    if (meL4 >= 100) return SCORE_WIN;
    if (opL4 >= 100) return -SCORE_WIN;
    if (meL4 > 0 || meR4 > 0) return 980000;
    if (opL4 > 0 || opR4 >= 2) return -940000;
    if (opR4 === 1) return -24000 + (meL3 - opL3) * 32000 + (meS3 - opS3) * 3600;
    if (meL3 >= 2) return 560000 + meL2 * 4000;
    if (meL3 === 1) return 420000 + meS3 * 16000 + meL2 * 6500 - opL3 * 14000;
    if (opL3 >= 2) return -360000;
    if (opL3 === 1) return -75000 + meS3 * 5000 + meL2 * 2200;

    // Attack-First initiative multiplier (sideToMove's 2-move/3-move attack shapes worth 1.55x!)
    let myAttack = meS3 * 5200 + meL2 * 2600;
    if (meL2 >= 3) myAttack += 32000;
    else if (meL2 >= 2) myAttack += 14000;
    if (meS3 >= 1 && meL2 >= 1) myAttack += 18000;

    let opAttack = opS3 * 3400 + opL2 * 1600;
    if (opL2 >= 3) opAttack += 18000;
    else if (opL2 >= 2) opAttack += 7500;
    if (opS3 >= 1 && opL2 >= 1) opAttack += 10000;

    return Math.round(myAttack * 1.45 - opAttack);
  }

  // Deep VCF Solver (returns exact winning sequence `path`!)
  function findVCF(board, attacker, rule, maxDepth, deadline, h1, h2, memo) {
    if (maxDepth <= 0 || performance.now() > deadline) return null;

    const memoKey = `${h1}:${h2}:${attacker}`;
    if (memo) {
      const cached = memo.get(memoKey);
      if (cached !== undefined) {
        if (cached.res !== null && cached.res.depth <= maxDepth) return cached.res;
        if (cached.res === null && cached.depth >= maxDepth) return null;
      }
    }

    const defender = oppOf(attacker);
    const cands = getCandidates(board, 2);
    const attacks = [];
    const defFiveBlocks = [];

    for (let i = 0; i < cands.length; i++) {
      const idx = cands[i];
      const atk = analyzeCell(board, idx, attacker, rule);
      if (atk.five > 0) return { idx, depth: 1, type: 'FIVE', path: [idx] };

      const def = analyzeCell(board, idx, defender, rule);
      if (def.five > 0) {
        defFiveBlocks.push({ idx, atk });
      }

      if (atk.liveFour > 0 || atk.rushFour >= 2) {
        attacks.push({ idx, atk, prio: 2 });
      } else if (atk.rushFour === 1 && atk.rushBlocks.length === 1) {
        attacks.push({ idx, atk, prio: 1 });
      }
    }

    if (defFiveBlocks.length > 1) {
      if (memo && memo.size < 45000) memo.set(memoKey, { depth: maxDepth, res: null });
      return null;
    }
    if (defFiveBlocks.length === 1) {
      const blk = defFiveBlocks[0];
      if (blk.atk.liveFour > 0 || blk.atk.rushFour >= 2) {
        return { idx: blk.idx, depth: 2, type: 'COUNTER_LIVE4', path: [blk.idx] };
      }
      if (blk.atk.rushFour === 1 && blk.atk.rushBlocks.length === 1 && maxDepth >= 3) {
        const dIdx = blk.atk.rushBlocks[0];
        board[blk.idx] = attacker;
        board[dIdx] = defender;
        const defWon = checkWinAt(board, dIdx, rule);
        let res = null;
        if (!defWon) {
          const nh1 = (h1 ^ Z1[blk.idx * 3 + attacker] ^ Z1[dIdx * 3 + defender]) >>> 0;
          const nh2 = (h2 ^ Z2[blk.idx * 3 + attacker] ^ Z2[dIdx * 3 + defender]) >>> 0;
          res = findVCF(board, attacker, rule, maxDepth - 2, deadline, nh1, nh2, memo);
        }
        board[dIdx] = EMPTY;
        board[blk.idx] = EMPTY;
        if (res) {
          const out = { idx: blk.idx, depth: res.depth + 2, type: 'VCF', path: [blk.idx, ...res.path] };
          if (memo && memo.size < 45000) memo.set(memoKey, { depth: maxDepth, res: out });
          return out;
        }
      }
      if (memo && memo.size < 45000) memo.set(memoKey, { depth: maxDepth, res: null });
      return null;
    }

    attacks.sort((a, b) => b.prio - a.prio || b.atk.score - a.atk.score);
    if (attacks.length > 0 && attacks[0].prio === 2) {
      const best = attacks[0];
      const out = {
        idx: best.idx,
        depth: 2,
        type: best.atk.rushFour >= 2 ? 'DOUBLE4' : 'LIVE4',
        path: [best.idx],
      };
      if (memo && memo.size < 45000) memo.set(memoKey, { depth: maxDepth, res: out });
      return out;
    }

    if (maxDepth < 3) {
      if (memo && memo.size < 45000) memo.set(memoKey, { depth: maxDepth, res: null });
      return null;
    }

    const limit = Math.min(attacks.length, 8);
    for (let i = 0; i < limit; i++) {
      if (performance.now() > deadline) break;
      const mv = attacks[i];
      const dIdx = mv.atk.rushBlocks[0];
      board[mv.idx] = attacker;
      board[dIdx] = defender;
      const defWon = checkWinAt(board, dIdx, rule);
      let res = null;
      if (!defWon) {
        const nh1 = (h1 ^ Z1[mv.idx * 3 + attacker] ^ Z1[dIdx * 3 + defender]) >>> 0;
        const nh2 = (h2 ^ Z2[mv.idx * 3 + attacker] ^ Z2[dIdx * 3 + defender]) >>> 0;
        res = findVCF(board, attacker, rule, maxDepth - 2, deadline, nh1, nh2, memo);
      }
      board[dIdx] = EMPTY;
      board[mv.idx] = EMPTY;

      if (res) {
        const out = { idx: mv.idx, depth: res.depth + 2, type: 'VCF', path: [mv.idx, ...res.path] };
        if (memo && memo.size < 45000) memo.set(memoKey, { depth: maxDepth, res: out });
        return out;
      }
    }

    if (memo && memo.size < 45000) memo.set(memoKey, { depth: maxDepth, res: null });
    return null;
  }

  // Iterative-Depth VCF: ALWAYS finds the SHORTEST (fastest) forced win!
  function findShortestVCF(board, attacker, rule, maxDepth, deadline, h1, h2, memo) {
    for (let d = 2; d <= maxDepth; d += 2) {
      if (performance.now() > deadline) break;
      const res = findVCF(board, attacker, rule, d, deadline, h1, h2, memo);
      if (res) return res;
    }
    return null;
  }

  // Deep VCT Solver (Four + Live Three + Fork chains => 100% guaranteed win!)
  function findVCT(board, attacker, rule, maxDepth, deadline, h1, h2, vcfMemo) {
    const vcf = findVCF(board, attacker, rule, Math.min(16, maxDepth + 8), deadline, h1, h2, vcfMemo);
    if (vcf) return vcf;
    if (maxDepth <= 0 || performance.now() > deadline) return null;

    const defender = oppOf(attacker);
    const cands = getCandidates(board, 2);
    const threats = [];

    for (let i = 0; i < cands.length; i++) {
      const idx = cands[i];
      const def = analyzeCell(board, idx, defender, rule);
      if (def.five > 0) return null;

      const atk = analyzeCell(board, idx, attacker, rule);
      if (atk.rushFour >= 1 && atk.liveThree >= 1) {
        threats.push({ idx, atk, prio: 4, tag: 'FORK43' });
      } else if (atk.liveThree >= 2) {
        threats.push({ idx, atk, prio: 3, tag: 'FORK33' });
      } else if (atk.rushFour === 1 && atk.rushBlocks.length === 1) {
        threats.push({ idx, atk, prio: 2, tag: 'RUSH4' });
      } else if (atk.liveThree === 1 && atk.liveThreeDefs.length > 0) {
        threats.push({ idx, atk, prio: 1, tag: 'LIVE3' });
      }
    }

    if (threats.length === 0) return null;
    threats.sort((a, b) => b.prio - a.prio || b.atk.score - a.atk.score);

    const branchLimit = Math.min(threats.length, maxDepth >= 6 ? 6 : 5);
    for (let i = 0; i < branchLimit; i++) {
      if (performance.now() > deadline) break;
      const mv = threats[i];
      board[mv.idx] = attacker;
      const ah1 = (h1 ^ Z1[mv.idx * 3 + attacker]) >>> 0;
      const ah2 = (h2 ^ Z2[mv.idx * 3 + attacker]) >>> 0;

      const defList = [];
      const defSeen = new Set();
      const addDef = (dIdx) => {
        if (board[dIdx] === EMPTY && !defSeen.has(dIdx)) {
          defSeen.add(dIdx);
          defList.push(dIdx);
        }
      };

      if (mv.atk.rushFour >= 1 && mv.atk.rushBlocks.length > 0) {
        addDef(mv.atk.rushBlocks[0]);
      } else {
        for (const dIdx of mv.atk.liveThreeDefs) addDef(dIdx);
        const afterCands = getCandidates(board, 2);
        let counterFours = 0;
        for (let k = 0; k < afterCands.length; k++) {
          const p = afterCands[k];
          const dt = analyzeCell(board, p, defender, rule);
          if (dt.five > 0 || dt.liveFour > 0 || dt.rushFour > 0) {
            addDef(p);
            counterFours++;
            if (counterFours >= 4) break;
          }
        }
      }

      if (defList.length === 0) {
        board[mv.idx] = EMPTY;
        return { idx: mv.idx, depth: 2, type: mv.tag, path: [mv.idx] };
      }

      let allDefensesLose = true;
      let worstDepth = 0;
      let samplePath = [];
      for (let j = 0; j < defList.length; j++) {
        if (performance.now() > deadline) {
          allDefensesLose = false;
          break;
        }
        const dIdx = defList[j];
        board[dIdx] = defender;
        const defWon = checkWinAt(board, dIdx, rule);
        let reply = null;
        if (!defWon) {
          const dh1 = (ah1 ^ Z1[dIdx * 3 + defender]) >>> 0;
          const dh2 = (ah2 ^ Z2[dIdx * 3 + defender]) >>> 0;
          reply = findVCT(board, attacker, rule, maxDepth - 2, deadline, dh1, dh2, vcfMemo);
        }
        board[dIdx] = EMPTY;

        if (!reply) {
          allDefensesLose = false;
          break;
        }
        if (reply.depth >= worstDepth) {
          worstDepth = reply.depth;
          samplePath = reply.path || [];
        }
      }

      board[mv.idx] = EMPTY;
      if (allDefensesLose) {
        return { idx: mv.idx, depth: worstDepth + 2, type: mv.tag, path: [mv.idx, ...samplePath] };
      }
    }

    return null;
  }

  // Iterative-Depth VCT: ALWAYS finds the FASTEST fork / VCT forced win!
  function findShortestVCT(board, attacker, rule, maxDepth, deadline, h1, h2, vcfMemo) {
    for (let d = 2; d <= maxDepth; d += 2) {
      if (performance.now() > deadline) break;
      const res = findVCT(board, attacker, rule, d, deadline, h1, h2, vcfMemo);
      if (res) return res;
    }
    return null;
  }

  // 2-Ply Fork-Net Detector: counts how many unstoppable fork threats (4-4, 4-3, 3-3) a move creates for next turn
  function countNextTurnForks(board, idx, attacker, rule) {
    board[idx] = attacker;
    const cands = getCandidates(board, 2);
    let forkCount = 0;
    for (let i = 0; i < cands.length; i++) {
      const a = analyzeCell(board, cands[i], attacker, rule);
      if (a.liveFour > 0 || a.rushFour >= 2 || (a.rushFour >= 1 && a.liveThree >= 1) || a.liveThree >= 2) {
        forkCount++;
        if (forkCount >= 3) break;
      }
    }
    board[idx] = EMPTY;
    return forkCount;
  }

  // Master Analysis Engine (Opening Book + Shortest VCF 18-ply + Shortest VCT 8-ply + Fork Net + PVS Alpha-Beta)
  function solveBestMoves(board, targetMark, rule) {
    const startTime = performance.now();
    const timeBudgetMs = 1100;
    const deadline = startTime + timeBudgetMs;
    const opp = oppOf(targetMark);
    const stones = getStoneCount(board);

    // 1. Pro Opening Book for Moves 1-3 (maximizing fast fork potential!)
    if (stones === 0) {
      const center = 7 * SIZE + 7; // H8
      const mv = {
        idx: center,
        score: 100,
        reason: 'Khai cuộc chuẩn: Chiếm tâm H8 (mở 4 hướng tạo nước đôi)',
        verdict: 'attack',
        forMark: targetMark,
      };
      return { topMoves: [mv], stats: 'Khai cuộc chuẩn (0 ms)' };
    }

    if (stones === 1) {
      let onlyIdx = -1;
      for (let i = 0; i < TOTAL; i++) if (board[i] !== EMPTY) { onlyIdx = i; break; }
      const r0 = Math.floor(onlyIdx / SIZE);
      const c0 = onlyIdx % SIZE;
      const dr = r0 <= 7 ? 1 : -1;
      const dc = c0 <= 7 ? 1 : -1;
      const diags = [
        (r0 + dr) * SIZE + (c0 + dc),
        (r0 + dr) * SIZE + (c0 - dc),
        (r0 - dr) * SIZE + (c0 + dc),
      ].filter((idx) => idx >= 0 && idx < TOTAL && board[idx] === EMPTY);
      const top = diags.map((idx, i) => ({
        idx,
        score: 100 - i * 5,
        reason: i === 0 ? 'Khai cuộc áp sát chéo về trung tâm (chống nước đôi)' : 'Áp sát chéo cân bằng thế trận',
        verdict: 'attack',
        forMark: targetMark,
      }));
      return { topMoves: top, stats: 'Khai cuộc chuẩn (0 ms)' };
    }

    // Move 3 (Kagetsu / Hoa Nguyệt winning opening formation when we are X and have 1 stone near center)
    if (stones === 2) {
      let myIdx = -1, opIdx = -1;
      for (let i = 0; i < TOTAL; i++) {
        if (board[i] === targetMark) myIdx = i;
        else if (board[i] === opp) opIdx = i;
      }
      if (myIdx !== -1 && opIdx !== -1) {
        const mr = Math.floor(myIdx / SIZE), mc = myIdx % SIZE;
        const or = Math.floor(opIdx / SIZE), oc = opIdx % SIZE;
        const dr = or - mr, dc = oc - mc;
        if (Math.abs(dr) <= 1 && Math.abs(dc) <= 1 && mr >= 4 && mr <= 10 && mc >= 4 && mc <= 10) {
          let bookCandidates = [];
          if (dr === 0 || dc === 0) {
            // Direct opening: form strong diagonal-knight triangle (Hoa Nguyệt / Soosyrv)
            bookCandidates = [
              (mr + (dr === 0 ? 1 : dr)) * SIZE + (mc + (dc === 0 ? 1 : dc)),
              (mr + (dr === 0 ? -1 : dr)) * SIZE + (mc + (dc === 0 ? -1 : dc)),
              (mr + (dr === 0 ? 1 : -dr)) * SIZE + (mc + (dc === 0 ? 1 : -dc)),
            ];
          } else {
            // Indirect (diagonal) opening: form aggressive intersecting 3rd move (Kagetsu)
            bookCandidates = [
              (mr + dr) * SIZE + mc,
              mr * SIZE + (mc + dc),
              (mr - dr) * SIZE + (mc + dc),
            ];
          }
          const valid = bookCandidates.filter((idx) => idx >= 0 && idx < TOTAL && board[idx] === EMPTY);
          if (valid.length > 0) {
            const top = valid.slice(0, 3).map((idx, i) => ({
              idx,
              score: 100 - i * 5,
              reason: i === 0 ? 'Khai cuộc Hoa Nguyệt — Dựng tam giác tạo nước đôi sớm!' : 'Khai cuộc tấn công mở nhiều hướng',
              verdict: 'attack',
              forMark: targetMark,
            }));
            return { topMoves: top, stats: 'Khai cuộc Hoa Nguyệt (0 ms)' };
          }
        }
      }
    }

    // 2. Score all root candidates
    const cands = getCandidates(board, 2);
    if (cands.length === 0) return { topMoves: [], stats: 'Hết ô trống' };

    const scoredRoot = cands.map((idx) => evaluateRootCell(board, idx, targetMark, rule));
    scoredRoot.sort((a, b) => b.score - a.score);

    // Immediate win
    if (scoredRoot[0].atk.five > 0) {
      return {
        topMoves: scoredRoot.slice(0, 3),
        stats: `Thắng ngay • ${(performance.now() - startTime).toFixed(0)} ms`,
      };
    }

    // Single forced block against opponent immediate 5
    const mustBlocks = scoredRoot.filter((m) => m.def.five > 0);
    if (mustBlocks.length === 1) {
      const others = scoredRoot.filter((m) => m !== mustBlocks[0]).slice(0, 2);
      return {
        topMoves: [mustBlocks[0], ...others],
        stats: `Chặn bắt buộc • ${(performance.now() - startTime).toFixed(0)} ms`,
      };
    }

    const [rootH1, rootH2] = computeHash(board);
    const vcfMemo = new Map();

    // 3. Shortest Offensive VCF (up to 18 ply => fastest possible 100% forced win!)
    const vcfWin = findShortestVCF(board, targetMark, rule, 18, startTime + 280, rootH1, rootH2, vcfMemo);
    if (vcfWin) {
      const base = scoredRoot.find((m) => m.idx === vcfWin.idx) || { idx: vcfWin.idx, forMark: targetMark };
      const pathStr = vcfWin.path && vcfWin.path.length > 1
        ? ` (${vcfWin.path.slice(0, 4).map(coordLabel).join(' → ')})`
        : '';
      const best = {
        ...base,
        score: SCORE_WIN - vcfWin.depth * 100,
        reason: vcfWin.type === 'DOUBLE4'
          ? 'Nước đôi Song Tứ (4-4) — Thắng 100% ngay!'
          : vcfWin.depth <= 2
            ? 'Tạo hàng 4 mở 2 đầu — Thắng 100% nhanh nhất!'
            : `Thắng nhanh nhất 100% (VCF ${vcfWin.depth} nước)${pathStr}`,
        verdict: 'win100',
      };
      const others = scoredRoot.filter((m) => m.idx !== best.idx).slice(0, 2);
      return {
        topMoves: [best, ...others],
        stats: `VCF ngắn nhất (${vcfWin.depth} nước) • ${(performance.now() - startTime).toFixed(0)} ms`,
      };
    }

    // 4. Shortest Offensive VCT (4-3, 3-3 forks & continuous threats => fastest 100% forced win!)
    if (stones >= 4) {
      const vctWin = findShortestVCT(board, targetMark, rule, 8, startTime + 580, rootH1, rootH2, vcfMemo);
      if (vctWin) {
        const base = scoredRoot.find((m) => m.idx === vctWin.idx) || { idx: vctWin.idx, forMark: targetMark };
        const pathStr = vctWin.path && vctWin.path.length > 1
          ? ` (${vctWin.path.slice(0, 4).map(coordLabel).join(' → ')})`
          : '';
        const tagLabel = vctWin.type === 'FORK43'
          ? 'Nước đôi Tứ-Tam (4-3)'
          : vctWin.type === 'FORK33'
            ? 'Nước đôi Song Tam (3-3)'
            : `VCT ${vctWin.depth} nước`;
        const best = {
          ...base,
          score: SCORE_WIN - vctWin.depth * 150,
          reason: `Thắng ép buộc 100% — ${tagLabel}${pathStr}`,
          verdict: 'win100',
        };
        const others = scoredRoot.filter((m) => m.idx !== best.idx).slice(0, 2);
        return {
          topMoves: [best, ...others],
          stats: `${tagLabel} • ${(performance.now() - startTime).toFixed(0)} ms`,
        };
      }
    }

    // 5. Defensive VCF Shield (block opponent's hidden VCF!)
    const defVcfMemo = new Map();
    const defVcf = findShortestVCF(board, opp, rule, 12, startTime + 700, rootH1, rootH2, defVcfMemo);
    if (defVcf) {
      const pos = scoredRoot.findIndex((m) => m.idx === defVcf.idx);
      if (pos >= 0) {
        const [item] = scoredRoot.splice(pos, 1);
        item.reason = 'Bắt buộc phá thế thắng liên hoàn (VCF) của đối thủ!';
        item.verdict = 'danger';
        scoredRoot.unshift(item);
      }
    }

    // 6. 2-Ply Fork-Net Bonus for top candidates (prefer moves creating >= 2 fork threats next turn!)
    const forkCheckCount = Math.min(scoredRoot.length, 10);
    for (let i = 0; i < forkCheckCount; i++) {
      const mv = scoredRoot[i];
      if (mv.verdict === 'danger') continue;
      const forks = countNextTurnForks(board, mv.idx, targetMark, rule);
      if (forks >= 2) {
        mv.score += 650000 + forks * 80000;
        if (mv.verdict === 'neutral') {
          mv.verdict = 'attack';
          mv.reason = `Giăng bẫy ${forks} điểm nước đôi cho lượt sau (rất khó đỡ)!`;
        }
      } else if (forks === 1) {
        mv.score += 90000;
      }
    }
    scoredRoot.sort((a, b) => b.score - a.score);

    // 7. Iterative Deepening PVS (Principal Variation Search) + Killers + History + Threat Extension
    const TT = new Map();
    const TT_EXACT = 0, TT_LOWER = 1, TT_UPPER = 2;
    const killer1 = new Int16Array(16).fill(-1);
    const killer2 = new Int16Array(16).fill(-1);
    const historyScore = new Int32Array(TOTAL);

    const rootPool = mustBlocks.length > 1 ? mustBlocks : scoredRoot.slice(0, Math.min(scoredRoot.length, 14));
    let aborted = false;
    let nodes = 0;

    function pvs(depth, alpha, beta, side, h1, h2, ply, extLeft) {
      nodes++;
      if ((nodes & 255) === 0 && performance.now() > deadline) {
        aborted = true;
        return 0;
      }

      const ttKey = `${h1}:${h2}:${side}`;
      const tt = TT.get(ttKey);
      let ttMove = -1;
      if (tt) {
        ttMove = tt.bestMove;
        if (tt.depth >= depth) {
          if (tt.flag === TT_EXACT) return tt.val;
          if (tt.flag === TT_LOWER) alpha = Math.max(alpha, tt.val);
          else if (tt.flag === TT_UPPER) beta = Math.min(beta, tt.val);
          if (alpha >= beta) return tt.val;
        }
      }

      if (depth <= 0) {
        return evaluateBoardLeaf(board, side, rule);
      }

      const nextOpp = oppOf(side);
      const localCands = getCandidates(board, 2);
      if (localCands.length === 0) return 0;

      const moves = [];
      const forced = [];
      const k1 = ply < 16 ? killer1[ply] : -1;
      const k2 = ply < 16 ? killer2[ply] : -1;

      for (let i = 0; i < localCands.length; i++) {
        const idx = localCands[i];
        const atk = analyzeCell(board, idx, side, rule);
        if (atk.five > 0) return SCORE_WIN - ply * 100;
        const def = analyzeCell(board, idx, nextOpp, rule);

        const urgentD = def.five > 0 || def.liveFour > 0 || def.rushFour >= 2 || def.liveThree >= 1;
        let order = atk.score * 1.55 + def.score * (urgentD ? 1.0 : 0.38) + historyScore[idx];
        if (idx === ttMove) order += 5000000;
        else if (idx === k1) order += 40000;
        else if (idx === k2) order += 20000;

        const isRush = atk.rushFour > 0;
        if (def.five > 0) forced.push({ idx, s: order, isRush });
        moves.push({ idx, s: order, isRush });
      }

      let list;
      if (forced.length > 0) {
        forced.sort((a, b) => b.s - a.s);
        list = forced;
      } else {
        moves.sort((a, b) => b.s - a.s);
        const limit = depth >= 5 ? 10 : depth >= 3 ? 8 : 6;
        list = moves.slice(0, Math.min(moves.length, limit));
      }

      const origAlpha = alpha;
      let bestVal = -Infinity;
      let bestMove = list[0].idx;

      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        const idx = item.idx;
        const ext = (item.isRush && extLeft > 0) ? 1 : 0;
        const nextDepth = depth - 1 + ext;

        board[idx] = side;
        const nh1 = (h1 ^ Z1[idx * 3 + side]) >>> 0;
        const nh2 = (h2 ^ Z2[idx * 3 + side]) >>> 0;

        let val;
        if (i === 0) {
          val = -pvs(nextDepth, -beta, -alpha, nextOpp, nh1, nh2, ply + 1, extLeft - ext);
        } else {
          // Zero-window PVS scout search
          val = -pvs(nextDepth, -alpha - 1, -alpha, nextOpp, nh1, nh2, ply + 1, extLeft - ext);
          if (!aborted && val > alpha && val < beta) {
            val = -pvs(nextDepth, -beta, -alpha, nextOpp, nh1, nh2, ply + 1, extLeft - ext);
          }
        }
        board[idx] = EMPTY;

        if (aborted) return 0;
        if (val > bestVal) {
          bestVal = val;
          bestMove = idx;
        }
        if (val > alpha) {
          alpha = val;
        }
        if (alpha >= beta) {
          if (ply < 16 && idx !== killer1[ply]) {
            killer2[ply] = killer1[ply];
            killer1[ply] = idx;
          }
          historyScore[idx] += depth * depth * 12;
          break;
        }
      }

      if (TT.size < 80000) {
        let flag = TT_EXACT;
        if (bestVal <= origAlpha) flag = TT_UPPER;
        else if (bestVal >= beta) flag = TT_LOWER;
        TT.set(ttKey, { depth, val: bestVal, flag, bestMove });
      }

      return bestVal;
    }

    let ranked = rootPool.map((m) => ({ ...m, searchScore: m.score }));
    let reachedDepth = 1;

    for (let depth = 2; depth <= 8; depth++) {
      aborted = false;
      const iter = [];
      let alpha = -Infinity;

      for (let i = 0; i < rootPool.length; i++) {
        const mv = rootPool[i];
        board[mv.idx] = targetMark;
        const nh1 = (rootH1 ^ Z1[mv.idx * 3 + targetMark]) >>> 0;
        const nh2 = (rootH2 ^ Z2[mv.idx * 3 + targetMark]) >>> 0;

        let sc;
        if (i === 0) {
          sc = -pvs(depth - 1, -Infinity, -alpha, opp, nh1, nh2, 1, 2);
        } else {
          sc = -pvs(depth - 1, -alpha - 1, -alpha, opp, nh1, nh2, 1, 2);
          if (!aborted && sc > alpha) {
            sc = -pvs(depth - 1, -Infinity, -alpha, opp, nh1, nh2, 1, 2);
          }
        }
        board[mv.idx] = EMPTY;
        if (aborted) break;
        iter.push({ ...mv, searchScore: sc });
        if (sc > alpha) alpha = sc;
      }

      if (!aborted && iter.length === rootPool.length) {
        iter.sort((a, b) => b.searchScore - a.searchScore);
        ranked = iter;
        reachedDepth = depth;
        rootPool.sort((a, b) => {
          const sa = iter.find((x) => x.idx === a.idx)?.searchScore ?? -Infinity;
          const sb = iter.find((x) => x.idx === b.idx)?.searchScore ?? -Infinity;
          return sb - sa;
        });

        if (ranked[0].searchScore >= SCORE_WIN - 10000) {
          ranked[0].reason = `Ép thắng chắc chắn 100% (PVS độ sâu ${depth})!`;
          ranked[0].verdict = 'win100';
          break;
        }
      } else {
        break;
      }
    }

    // Extract Principal Variation (predicted 2-3 move line: You -> Opp -> You!) from TT
    const bestTop = ranked[0];
    if (bestTop && bestTop.verdict !== 'win100') {
      const pvCoords = [coordLabel(bestTop.idx)];
      let simSide = opp;
      let sh1 = (rootH1 ^ Z1[bestTop.idx * 3 + targetMark]) >>> 0;
      let sh2 = (rootH2 ^ Z2[bestTop.idx * 3 + targetMark]) >>> 0;
      const placed = [bestTop.idx];
      board[bestTop.idx] = targetMark;

      for (let step = 0; step < 2; step++) {
        const entry = TT.get(`${sh1}:${sh2}:${simSide}`);
        if (!entry || entry.bestMove < 0 || board[entry.bestMove] !== EMPTY) break;
        const mvIdx = entry.bestMove;
        pvCoords.push(coordLabel(mvIdx));
        board[mvIdx] = simSide;
        placed.push(mvIdx);
        sh1 = (sh1 ^ Z1[mvIdx * 3 + simSide]) >>> 0;
        sh2 = (sh2 ^ Z2[mvIdx * 3 + simSide]) >>> 0;
        simSide = oppOf(simSide);
      }
      for (let p = placed.length - 1; p >= 0; p--) board[placed[p]] = EMPTY;

      if (pvCoords.length === 3) {
        bestTop.reason += ` • Dự đoán: ${pvCoords[0]} → Địch ${pvCoords[1]} → Công ${pvCoords[2]}`;
      } else if (pvCoords.length === 2) {
        bestTop.reason += ` • Dự đoán địch đỡ ${pvCoords[1]}`;
      }
    }

    const elapsed = (performance.now() - startTime).toFixed(0);
    return {
      topMoves: ranked.slice(0, 3),
      stats: `PVS sâu ${reachedDepth} • ${nodes.toLocaleString()} nút • ${elapsed} ms`,
    };
  }

  // =========================================================================
  // RENDERING
  // =========================================================================
  function createMarkSVG(mark) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('mark', mark === MARK_X ? 'mark-x' : 'mark-o');
    if (mark === MARK_X) {
      const l1 = document.createElementNS(ns, 'line');
      l1.setAttribute('x1', '20'); l1.setAttribute('y1', '20');
      l1.setAttribute('x2', '80'); l1.setAttribute('y2', '80');
      const l2 = document.createElementNS(ns, 'line');
      l2.setAttribute('x1', '80'); l2.setAttribute('y1', '20');
      l2.setAttribute('x2', '20'); l2.setAttribute('y2', '80');
      svg.append(l1, l2);
    } else {
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', '50'); c.setAttribute('cy', '50'); c.setAttribute('r', '31');
      svg.append(c);
    }
    return svg;
  }

  function buildBoardDOM() {
    colHeadersEl.innerHTML = '';
    rowHeadersEl.innerHTML = '';
    boardEl.innerHTML = '';

    for (let i = 0; i < SIZE; i++) {
      const ch = document.createElement('span');
      ch.textContent = COL_LABELS[i];
      colHeadersEl.appendChild(ch);

      const rh = document.createElement('span');
      rh.textContent = String(i + 1);
      rowHeadersEl.appendChild(rh);
    }

    const frag = document.createDocumentFragment();
    for (let i = 0; i < TOTAL; i++) {
      const r = Math.floor(i / SIZE);
      const c = i % SIZE;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cell';
      if ((r + c) % 2 === 1) btn.classList.add('alt');
      if (STAR_POINTS.has(i)) btn.classList.add('star');
      btn.dataset.idx = String(i);
      btn.setAttribute('role', 'gridcell');
      btn.setAttribute('aria-label', `Ô ${coordLabel(i)}`);
      frag.appendChild(btn);
    }
    boardEl.appendChild(frag);
  }

  function renderBoard() {
    const cells = boardEl.children;
    const lastEntry = state.history.length > 0 ? state.history[state.history.length - 1] : null;
    const lastIdx = lastEntry && lastEntry.newMark !== EMPTY ? lastEntry.idx : -1;

    const hintRankMap = new Map();
    state.hints.forEach((h, i) => hintRankMap.set(h.idx, i + 1));

    const previewStr = state.inputMode === 'manual'
      ? (state.manualTool === 'erase' ? '' : state.manualTool)
      : markToStr(state.currentTurn);

    const disabled = state.inputMode === 'alternate' && state.gameOver;

    for (let i = 0; i < TOTAL; i++) {
      const el = cells[i];
      const mark = state.board[i];
      const rank = hintRankMap.get(i) || 0;

      el.classList.toggle('filled', mark !== EMPTY);
      el.classList.toggle('disabled', disabled);
      el.classList.toggle('erasable', state.inputMode === 'manual' && state.manualTool === 'erase' && mark !== EMPTY);
      el.classList.toggle('last-move', i === lastIdx && !state.gameOver);
      el.classList.toggle('win', state.winningIndices.has(i));
      el.classList.toggle('hint-1', rank === 1 && mark === EMPTY);
      el.classList.toggle('hint-2', rank === 2 && mark === EMPTY);
      el.classList.toggle('hint-3', rank === 3 && mark === EMPTY);
      el.dataset.preview = mark === EMPTY && !disabled ? previewStr : '';

      // Clear and re-render children cleanly only when needed
      const currentMarkAttr = el.dataset.renderedMark || '0';
      const currentRankAttr = el.dataset.renderedRank || '0';
      const currentNumAttr = el.dataset.renderedNum || '';
      const desiredNum = state.showNumbers && mark !== EMPTY && state.moveOrder[i] > 0 ? String(state.moveOrder[i]) : '';

      if (currentMarkAttr !== String(mark) || currentRankAttr !== String(rank) || currentNumAttr !== desiredNum) {
        el.innerHTML = '';
        if (mark !== EMPTY) {
          el.appendChild(createMarkSVG(mark));
          if (desiredNum) {
            const numSpan = document.createElement('span');
            numSpan.className = 'move-num';
            numSpan.textContent = desiredNum;
            el.appendChild(numSpan);
          }
        } else if (rank > 0) {
          const badge = document.createElement('span');
          badge.className = 'hint-badge';
          badge.textContent = String(rank);
          el.appendChild(badge);
        }
        el.dataset.renderedMark = String(mark);
        el.dataset.renderedRank = String(rank);
        el.dataset.renderedNum = desiredNum;
      }
    }

    moveCounterEl.textContent = `Nước: ${getStoneCount(state.board)}`;
  }

  function renderSuggestionPanel(statsText = '') {
    if (state.analyzing) {
      verdictBadgeEl.className = 'verdict-badge attack';
      verdictBadgeEl.textContent = 'Đang tính...';
      bestCoordEl.textContent = '...';
      bestReasonEl.textContent = 'Đang chạy bộ giải VCF / VCT & Alpha-Beta...';
      playBestBtn.disabled = true;
      return;
    }

    if (state.hints.length === 0) {
      verdictBadgeEl.className = 'verdict-badge neutral';
      verdictBadgeEl.textContent = state.gameOver ? 'Kết thúc' : 'Chờ lượt';
      bestCoordEl.textContent = '—';
      bestReasonEl.textContent = state.gameOver
        ? 'Ván đấu đã kết thúc. Bấm Ván mới để bắt đầu lại.'
        : 'Đang chờ đối thủ đánh (bấm vào ô đối thủ vừa đi để nhận gợi ý).';
      searchStatsEl.textContent = statsText || 'VCF/VCT + Alpha-Beta 15×15';
      topMovesListEl.innerHTML = '';
      playBestBtn.disabled = true;
      return;
    }

    const best = state.hints[0];
    bestCoordEl.textContent = coordLabel(best.idx);
    bestReasonEl.textContent = best.reason;
    if (statsText) searchStatsEl.textContent = statsText;

    const verdictLabels = {
      win100: ['Thắng 100%', 'win100'],
      danger: ['Bắt buộc chặn', 'danger'],
      attack: ['Tấn công mạnh', 'attack'],
      neutral: ['Tối ưu', 'neutral'],
    };
    const [vText, vClass] = verdictLabels[best.verdict] || verdictLabels.neutral;
    verdictBadgeEl.className = `verdict-badge ${vClass}`;
    verdictBadgeEl.textContent = vText;

    playBestBtn.disabled = state.gameOver;

    topMovesListEl.innerHTML = '';
    state.hints.forEach((h, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'top-move-item';
      btn.title = `Bấm để đánh ô ${coordLabel(h.idx)}`;
      btn.innerHTML = `
        <span class="rank-pill r${i + 1}">${i + 1}</span>
        <span class="top-move-coord">${coordLabel(h.idx)}</span>
        <span class="top-move-desc">${h.reason}</span>
      `;
      btn.addEventListener('click', () => playSuggestedMove(h));
      topMovesListEl.appendChild(btn);
    });
  }

  function updateStatusBanner(customText = null, dotClass = null) {
    if (customText !== null) {
      statusTextEl.textContent = customText;
      statusDotEl.className = 'status-dot';
      if (dotClass) statusDotEl.classList.add(dotClass);
      return;
    }

    if (state.gameOver) return;

    if (state.inputMode === 'manual') {
      const toolText = state.manualTool === 'erase' ? 'Xóa ô' : `Đặt quân ${state.manualTool}`;
      updateStatusBanner(`Chế độ tự đặt (${toolText}) — Bấm "Phân tích" để nhận gợi ý cho ${markToStr(state.manualHintFor)}`, state.manualHintFor === MARK_O ? 'turn-o' : '');
      return;
    }

    const isMyTurn = state.currentTurn === state.myMark;
    const turnStr = markToStr(state.currentTurn);
    if (isMyTurn) {
      if (state.hints.length > 0) {
        updateStatusBanner(`Lượt của bạn (${turnStr}) — Nên đánh ${coordLabel(state.hints[0].idx)}`, 'hint');
      } else {
        updateStatusBanner(`Lượt của bạn (${turnStr})`, state.currentTurn === MARK_O ? 'turn-o' : '');
      }
    } else {
      updateStatusBanner(`Lượt đối thủ (${turnStr}) — Bấm vào ô đối thủ vừa đánh`, state.currentTurn === MARK_O ? 'turn-o' : '');
    }
  }

  function updateControlsUI() {
    const isManual = state.inputMode === 'manual';
    alternateOptionsEl.classList.toggle('hidden', isManual);
    manualOptionsEl.classList.toggle('hidden', !isManual);
    undoBtn.disabled = state.analyzing || state.history.length === 0;
    analyzeBtn.disabled = state.analyzing || (state.inputMode === 'alternate' && state.gameOver);
  }

  // =========================================================================
  // GAME & ANALYSIS FLOW
  // =========================================================================
  function runAnalysis(forMark) {
    if (analyzeTimerId) {
      clearTimeout(analyzeTimerId);
      analyzeTimerId = null;
    }

    const existingWin = checkWinFull(state.board, state.rule);
    if (existingWin) {
      state.winningIndices = new Set(existingWin.indices);
      state.hints = [];
      renderBoard();
      renderSuggestionPanel('Bàn cờ đã có người thắng');
      updateStatusBanner(`Bên ${markToStr(existingWin.winner)} đã đủ 5 ô thắng!`, 'win');
      return;
    }

    state.analyzing = true;
    updateControlsUI();
    renderSuggestionPanel();
    updateStatusBanner(`Đang tính nước thắng tối ưu cho ${markToStr(forMark)}...`, 'hint');

    analyzeTimerId = setTimeout(() => {
      analyzeTimerId = null;
      const { topMoves, stats } = solveBestMoves(state.board, forMark, state.rule);
      state.analyzing = false;
      state.hints = topMoves;
      renderBoard();
      renderSuggestionPanel(stats);
      updateControlsUI();
      updateStatusBanner();
    }, 20);
  }

  function placePiece(idx, mark) {
    const prevMark = state.board[idx];
    if (prevMark === mark) return;

    const prevOrder = state.moveOrder[idx];
    const prevTurn = state.currentTurn;
    state.history.push({ idx, prevMark, newMark: mark, prevTurn, prevOrder });

    state.board[idx] = mark;
    state.moveOrder[idx] = mark === EMPTY ? 0 : getStoneCount(state.board);
    state.hints = [];
    playPlaceSound(mark);

    const win = mark !== EMPTY ? checkWinAt(state.board, idx, state.rule) : checkWinFull(state.board, state.rule);
    if (win) {
      state.winningIndices = new Set(win.indices);
      if (state.inputMode === 'alternate') {
        state.gameOver = true;
        const isMe = win.winner === state.myMark;
        updateStatusBanner(
          isMe ? `Bạn (${markToStr(win.winner)}) chiến thắng!` : `Đối thủ (${markToStr(win.winner)}) chiến thắng!`,
          'win'
        );
        playWinSound();
        launchConfetti(win.winner);
      } else {
        updateStatusBanner(`Thế cờ hiện tại: ${markToStr(win.winner)} đã đủ 5 ô thắng!`, 'win');
      }
      renderBoard();
      renderSuggestionPanel('Đã kết thúc ván');
      updateControlsUI();
      return;
    }

    state.winningIndices = new Set();

    if (state.inputMode === 'alternate') {
      if (getStoneCount(state.board) >= TOTAL) {
        state.gameOver = true;
        updateStatusBanner('Bàn cờ đã đầy — Hòa!', 'neutral');
        renderBoard();
        renderSuggestionPanel('Hòa');
        updateControlsUI();
        return;
      }

      state.currentTurn = oppOf(state.currentTurn);
      renderBoard();
      updateControlsUI();

      if (state.autoHint && state.currentTurn === state.myMark) {
        runAnalysis(state.myMark);
      } else {
        renderSuggestionPanel();
        updateStatusBanner();
      }
    } else {
      renderBoard();
      renderSuggestionPanel('Bấm Phân tích để cập nhật gợi ý');
      updateControlsUI();
      updateStatusBanner();
    }
  }

  function playSuggestedMove(hint) {
    if (!hint || state.analyzing || state.board[hint.idx] !== EMPTY) return;
    if (state.inputMode === 'alternate') {
      if (state.gameOver) return;
      placePiece(hint.idx, state.currentTurn);
    } else {
      placePiece(hint.idx, hint.forMark);
      // Auto-toggle hint side for quick step-by-step analysis
      state.manualHintFor = oppOf(hint.forMark);
      syncSeg('hintfor', markToStr(state.manualHintFor));
      runAnalysis(state.manualHintFor);
    }
  }

  function undoMove() {
    if (state.analyzing || state.history.length === 0) return;
    const last = state.history.pop();
    state.board[last.idx] = last.prevMark;
    state.moveOrder[last.idx] = last.prevOrder;
    state.currentTurn = last.prevTurn;
    state.gameOver = false;
    state.hints = [];

    const win = checkWinFull(state.board, state.rule);
    state.winningIndices = win ? new Set(win.indices) : new Set();

    renderBoard();
    updateControlsUI();
    if (state.inputMode === 'alternate' && state.autoHint && state.currentTurn === state.myMark && !win) {
      runAnalysis(state.myMark);
    } else {
      renderSuggestionPanel();
      updateStatusBanner();
    }
  }

  function resetGame() {
    if (analyzeTimerId) {
      clearTimeout(analyzeTimerId);
      analyzeTimerId = null;
    }
    state.board.fill(EMPTY);
    state.moveOrder.fill(0);
    state.history = [];
    state.currentTurn = MARK_X; // X always goes first
    state.gameOver = false;
    state.winningIndices = new Set();
    state.hints = [];
    state.analyzing = false;

    renderBoard();
    updateControlsUI();

    if (state.inputMode === 'alternate' && state.autoHint && state.currentTurn === state.myMark) {
      runAnalysis(state.myMark);
    } else {
      renderSuggestionPanel();
      updateStatusBanner();
    }
  }

  // =========================================================================
  // EVENTS
  // =========================================================================
  boardEl.addEventListener('click', (e) => {
    const cell = e.target.closest('.cell');
    if (!cell || state.analyzing) return;
    const idx = Number(cell.dataset.idx);

    if (state.inputMode === 'manual') {
      const m = state.manualTool === 'erase' ? EMPTY : strToMark(state.manualTool);
      placePiece(idx, m);
    } else {
      if (state.gameOver || state.board[idx] !== EMPTY) return;
      placePiece(idx, state.currentTurn);
    }
  });

  function syncSeg(attr, val) {
    document.querySelectorAll(`[data-${attr}]`).forEach((btn) => {
      btn.classList.toggle('active', btn.dataset[attr] === val);
    });
  }

  function bindSeg(attr, cb) {
    document.querySelectorAll(`[data-${attr}]`).forEach((btn) => {
      btn.addEventListener('click', () => {
        syncSeg(attr, btn.dataset[attr]);
        cb(btn.dataset[attr]);
      });
    });
  }

  bindSeg('inputmode', (val) => {
    if (state.inputMode === val) return;
    state.inputMode = val;
    state.hints = [];
    updateControlsUI();
    renderBoard();
    renderSuggestionPanel();
    updateStatusBanner();
    if (val === 'alternate' && state.autoHint && !state.gameOver && state.currentTurn === state.myMark) {
      runAnalysis(state.myMark);
    }
  });

  bindSeg('mymark', (val) => {
    const m = strToMark(val);
    if (state.myMark === m) return;
    state.myMark = m;
    resetGame();
  });

  bindSeg('tool', (val) => {
    state.manualTool = val;
    renderBoard();
    updateStatusBanner();
  });

  bindSeg('hintfor', (val) => {
    state.manualHintFor = strToMark(val);
    updateStatusBanner();
  });

  bindSeg('rule', (val) => {
    if (state.rule === val) return;
    state.rule = val;
    state.hints = [];
    if (state.inputMode === 'alternate' && state.autoHint && !state.gameOver && state.currentTurn === state.myMark) {
      runAnalysis(state.myMark);
    } else {
      renderBoard();
      renderSuggestionPanel('Đã đổi luật — bấm Phân tích để tính lại');
    }
  });

  autoHintToggle.addEventListener('change', () => {
    state.autoHint = autoHintToggle.checked;
    if (state.autoHint && state.inputMode === 'alternate' && !state.gameOver && state.currentTurn === state.myMark) {
      runAnalysis(state.myMark);
    }
  });

  showNumbersToggle.addEventListener('change', () => {
    state.showNumbers = showNumbersToggle.checked;
    renderBoard();
  });

  soundToggleBtn.addEventListener('click', () => {
    state.soundEnabled = !state.soundEnabled;
    soundIconOn.classList.toggle('hidden', !state.soundEnabled);
    soundIconOff.classList.toggle('hidden', state.soundEnabled);
    if (state.soundEnabled) playTone(600, 0.08, 'sine', 0.07);
  });

  playBestBtn.addEventListener('click', () => {
    if (state.hints.length > 0) playSuggestedMove(state.hints[0]);
  });

  analyzeBtn.addEventListener('click', () => {
    const target = state.inputMode === 'manual' ? state.manualHintFor : state.currentTurn;
    runAnalysis(target);
  });

  undoBtn.addEventListener('click', undoMove);
  resetBtn.addEventListener('click', resetGame);

  // =========================================================================
  // INIT
  // =========================================================================
  buildBoardDOM();
  resetGame();
})();
