/* global io */

const GOOD = new Set(['PAZ', 'ALEGRIA', 'AMOR']);
const BAD = new Set(['MEDO', 'ANSIEDADE']);

function getSocketUrl() {
  const u = typeof window !== 'undefined' && window.__GOOD_WORDS_SOCKET_URL__;
  if (typeof u === 'string' && u.trim().length > 0) return u.trim().replace(/\/$/, '');
  return undefined;
}

const socket = io(getSocketUrl(), {
  path: '/socket.io/',
  transports: ['websocket', 'polling'],
  upgrade: true,
  rememberUpgrade: true,
});

let mySocketId = null;
let goodWordsRef = GOOD;
let badWordsRef = BAD;
let currentWordSeq = null;
let clickedCurrentSeq = false;
let timerInterval = null;
let countdownRaf = null;
let lastCountdownText = null;

const LEADERBOARD_FLIP_MS = 400;
const COUNTDOWN_GO_MS = 200;

function prefersReducedMotion() {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function stopCountdownUi() {
  if (countdownRaf != null) {
    cancelAnimationFrame(countdownRaf);
    countdownRaf = null;
  }
  lastCountdownText = null;
  const overlay = document.getElementById('countdown-overlay');
  const numEl = document.getElementById('countdown-number');
  if (overlay) {
    overlay.hidden = true;
    overlay.setAttribute('aria-hidden', 'true');
  }
  if (numEl) {
    numEl.classList.remove('countdown-pop', 'countdown-go');
  }
}

/**
 * @param {{ endsAt: number; durationMs: number }} data
 */
function startPreGameCountdown(data) {
  stopCountdownUi();
  const overlay = document.getElementById('countdown-overlay');
  const numEl = document.getElementById('countdown-number');
  if (!overlay || !numEl) return;

  const { endsAt, durationMs } = data;
  const numbersMs = Math.max(0, durationMs - COUNTDOWN_GO_MS);

  overlay.hidden = false;
  overlay.setAttribute('aria-hidden', 'false');

  setError(document.getElementById('lobby-error'), '');
  showScreen('game');
  setWord(null, null, false);
  document.getElementById('game-timer').textContent = '—';

  function frame() {
    const remaining = endsAt - Date.now();
    const elapsed = durationMs - remaining;

    let text;
    if (elapsed < numbersMs) {
      if (elapsed < 1000) text = '3';
      else if (elapsed < 2000) text = '2';
      else text = '1';
    } else {
      text = 'GO!';
    }

    if (text !== lastCountdownText) {
      lastCountdownText = text;
      numEl.classList.remove('countdown-pop', 'countdown-go');
      if (text === 'GO!') {
        numEl.classList.add('countdown-go');
      }
      if (!prefersReducedMotion()) {
        void numEl.offsetWidth;
        numEl.classList.add('countdown-pop');
      }
    }
    numEl.textContent = text;

    if (remaining > -120) {
      countdownRaf = requestAnimationFrame(frame);
    } else {
      countdownRaf = null;
    }
  }

  countdownRaf = requestAnimationFrame(frame);
}

const screens = {
  entry: document.getElementById('screen-entry'),
  lobby: document.getElementById('screen-lobby'),
  game: document.getElementById('screen-game'),
  results: document.getElementById('screen-results'),
};

function showScreen(name) {
  Object.values(screens).forEach((el) => el.classList.remove('active'));
  screens[name].classList.add('active');
}

function setError(el, msg) {
  if (!msg) {
    el.hidden = true;
    el.textContent = '';
    return;
  }
  el.hidden = false;
  el.textContent = msg;
}

function renderLobby(data) {
  document.getElementById('lobby-code').textContent = data.code;
  document.getElementById('lobby-count').textContent = `${data.players.length} / ${data.maxPlayers} jogadores`;
  const ul = document.getElementById('lobby-players');
  ul.innerHTML = '';
  const hostId = data.hostId;
  data.players.forEach((p) => {
    const li = document.createElement('li');
    li.classList.add('player-row');
    const nameSpan = document.createElement('span');
    nameSpan.className = 'player-name';
    nameSpan.textContent = p.name;
    li.appendChild(nameSpan);
    if (p.id === hostId) {
      const badge = document.createElement('span');
      badge.className = 'host-badge';
      badge.textContent = 'Anfitrião';
      li.appendChild(badge);
    }
    ul.appendChild(li);
  });
  const isHost = hostId === mySocketId;
  document.getElementById('btn-start').disabled = !isHost;
  const hint = document.getElementById('lobby-host-only');
  hint.hidden = isHost;
}

function capturePrevScores(ol) {
  const m = new Map();
  ol.querySelectorAll(':scope > li[data-player-id]').forEach((li) => {
    const pts = li.querySelector('.pts');
    if (pts && li.dataset.playerId) {
      const n = Number(pts.textContent);
      if (Number.isFinite(n)) m.set(li.dataset.playerId, n);
    }
  });
  return m;
}

function updateLiveLeaderboard(list) {
  const ol = document.getElementById('scoreboard');
  if (!list.length) {
    ol.innerHTML = '';
    return;
  }

  const isFirstPaint = ol.children.length === 0;
  const prevScores = capturePrevScores(ol);
  const oldRects = new Map();
  ol.querySelectorAll(':scope > li[data-player-id]').forEach((li) => {
    oldRects.set(li.dataset.playerId, li.getBoundingClientRect());
  });

  const pool = new Map();
  ol.querySelectorAll(':scope > li[data-player-id]').forEach((li) => {
    pool.set(li.dataset.playerId, li);
  });

  const nextIds = new Set(list.map((p) => p.id));
  pool.forEach((li, id) => {
    if (!nextIds.has(id)) {
      li.remove();
      pool.delete(id);
    }
  });

  list.forEach((p, index) => {
    let li = pool.get(p.id);
    if (!li) {
      li = document.createElement('li');
      li.dataset.playerId = p.id;
      li.innerHTML = '<span class="name"></span><span class="pts"></span>';
      pool.set(p.id, li);
    }

    const rank = index + 1;
    li.classList.toggle('me', p.id === mySocketId);
    li.classList.remove('rank-1', 'rank-2', 'rank-3');
    if (rank === 1) li.classList.add('rank-1');
    else if (rank === 2) li.classList.add('rank-2');
    else if (rank === 3) li.classList.add('rank-3');

    const nameEl = li.querySelector('.name');
    const ptsEl = li.querySelector('.pts');
    nameEl.textContent = p.name;

    const prev = prevScores.get(p.id);
    if (!prefersReducedMotion() && !isFirstPaint && prev !== undefined && prev !== p.score) {
      ptsEl.classList.remove('pts-up', 'pts-down');
      ptsEl.offsetWidth;
      if (p.score > prev) ptsEl.classList.add('pts-up');
      else ptsEl.classList.add('pts-down');
      ptsEl.addEventListener(
        'animationend',
        () => ptsEl.classList.remove('pts-up', 'pts-down'),
        { once: true }
      );
    }
    ptsEl.textContent = String(p.score);
  });

  list.forEach((p) => {
    ol.appendChild(pool.get(p.id));
  });

  if (isFirstPaint || prefersReducedMotion()) return;

  requestAnimationFrame(() => {
    const items = [...ol.querySelectorAll(':scope > li[data-player-id]')];
    items.forEach((li) => {
      const id = li.dataset.playerId;
      const old = oldRects.get(id);
      if (!old) {
        li.classList.add('is-entering');
        li.addEventListener('animationend', () => li.classList.remove('is-entering'), { once: true });
        return;
      }
      const neu = li.getBoundingClientRect();
      const dx = old.left - neu.left;
      const dy = old.top - neu.top;
      if (dx === 0 && dy === 0) return;
      li.style.transform = `translate(${dx}px, ${dy}px)`;
      li.style.transition = 'none';
    });

    requestAnimationFrame(() => {
      items.forEach((li) => {
        if (!li.style.transform) return;
        li.style.transition = `transform ${LEADERBOARD_FLIP_MS}ms cubic-bezier(0.22, 1, 0.36, 1)`;
        li.style.transform = '';
        const onEnd = (e) => {
          if (e.propertyName !== 'transform') return;
          li.style.transition = '';
          li.style.transform = '';
          li.removeEventListener('transitionend', onEnd);
        };
        li.addEventListener('transitionend', onEnd);
      });
    });
  });
}

function renderFinalRanking(ranking) {
  const ol = document.getElementById('final-ranking');
  ol.innerHTML = '';
  ranking.forEach((p, index) => {
    const li = document.createElement('li');
    if (p.id === mySocketId) li.classList.add('me');
    const rank = index + 1;
    if (rank === 1) li.classList.add('rank-1');
    else if (rank === 2) li.classList.add('rank-2');
    else if (rank === 3) li.classList.add('rank-3');
    li.innerHTML = `<span class="name"></span><span class="pts"></span>`;
    li.querySelector('.name').textContent = p.name;
    li.querySelector('.pts').textContent = p.score;
    ol.appendChild(li);
  });
}

function applyWordButtonStyle(word) {
  const btn = document.getElementById('word-button');
  btn.classList.remove('state-good', 'state-bad', 'state-neutral');
  if (goodWordsRef.has(word)) btn.classList.add('state-good');
  else if (badWordsRef.has(word)) btn.classList.add('state-bad');
  else btn.classList.add('state-neutral');
}

function setWord(word, seq, enabled) {
  document.getElementById('word-text').textContent = word || '—';
  currentWordSeq = seq;
  clickedCurrentSeq = false;
  const btn = document.getElementById('word-button');
  btn.disabled = !enabled || word == null;
  if (word) applyWordButtonStyle(word);
  else {
    btn.classList.remove('state-good', 'state-bad');
    btn.classList.add('state-neutral');
  }
}

function clearTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
}

function startTimerDisplay(endsAt) {
  clearTimer();
  const el = document.getElementById('game-timer');
  const tick = () => {
    const s = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    el.textContent = String(s);
    if (s <= 0) clearTimer();
  };
  tick();
  timerInterval = setInterval(tick, 250);
}

socket.on('connect', () => {
  mySocketId = socket.id;
});

socket.on('lobby', (data) => {
  setError(document.getElementById('lobby-error'), '');
  renderLobby(data);
  showScreen('lobby');
});

socket.on('preGameCountdown', (data) => {
  if (data?.endsAt && data?.durationMs != null) {
    startPreGameCountdown({ endsAt: data.endsAt, durationMs: data.durationMs });
  }
});

socket.on('countdownCancelled', () => {
  stopCountdownUi();
  showScreen('lobby');
});

socket.on('gameStart', (data) => {
  stopCountdownUi();
  goodWordsRef = new Set(data.goodWords || [...GOOD]);
  badWordsRef = new Set(data.badWords || [...BAD]);
  setError(document.getElementById('lobby-error'), '');
  showScreen('game');
  startTimerDisplay(data.endsAt);
  setWord(null, null, false);
});

socket.on('word', (data) => {
  setWord(data.word, data.seq, true);
  startTimerDisplay(data.endsAt);
});

socket.on('scoreboard', (list) => {
  updateLiveLeaderboard(list);
});

socket.on('clickAck', (payload) => {
  if (payload.playerId === mySocketId && payload.seq === currentWordSeq) {
    clickedCurrentSeq = true;
    document.getElementById('word-button').disabled = true;
  }
});

socket.on('gameOver', (data) => {
  stopCountdownUi();
  clearTimer();
  document.getElementById('game-timer').textContent = '0';
  renderFinalRanking(data.ranking);
  showScreen('results');
});

document.getElementById('btn-create').addEventListener('click', () => {
  const name = document.getElementById('input-name').value.trim();
  setError(document.getElementById('entry-error'), '');
  if (!name) {
    setError(document.getElementById('entry-error'), 'Digite seu nome.');
    return;
  }
  socket.emit('createRoom', { name }, (res) => {
    if (!res?.ok) {
      setError(document.getElementById('entry-error'), res?.error || 'Erro ao criar sala.');
      return;
    }
  });
});

document.getElementById('btn-join').addEventListener('click', () => {
  const name = document.getElementById('input-name').value.trim();
  const code = document.getElementById('input-code').value.trim().toUpperCase();
  setError(document.getElementById('entry-error'), '');
  if (!name) {
    setError(document.getElementById('entry-error'), 'Digite seu nome.');
    return;
  }
  if (!code) {
    setError(document.getElementById('entry-error'), 'Digite o código da sala.');
    return;
  }
  socket.emit('joinRoom', { name, code }, (res) => {
    if (!res?.ok) {
      setError(document.getElementById('entry-error'), res?.error || 'Não foi possível entrar.');
    }
  });
});

document.getElementById('btn-start').addEventListener('click', () => {
  setError(document.getElementById('lobby-error'), '');
  socket.emit('startGame', (res) => {
    if (!res?.ok) setError(document.getElementById('lobby-error'), res?.error || 'Erro ao iniciar.');
  });
});

document.getElementById('word-button').addEventListener('click', () => {
  if (clickedCurrentSeq || currentWordSeq == null) return;
  const word = document.getElementById('word-text').textContent;
  socket.emit('clickWord', { seq: currentWordSeq, word });
});

document.getElementById('btn-copy-code').addEventListener('click', async () => {
  const code = document.getElementById('lobby-code').textContent;
  try {
    await navigator.clipboard.writeText(code);
  } catch {
    /* ignore */
  }
});

document.getElementById('btn-play-again').addEventListener('click', () => {
  stopCountdownUi();
  socket.emit('leaveRoom');
  showScreen('entry');
  setError(document.getElementById('entry-error'), '');
});

document.getElementById('input-code').addEventListener('input', (e) => {
  e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
});
