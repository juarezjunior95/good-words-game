const express = require('express');
const http = require('http');
const path = require('path');
const { Server } = require('socket.io');

const PORT = Number.parseInt(process.env.PORT, 10) || 3000;
const NODE_ENV = process.env.NODE_ENV || 'development';
const SOCKET_PUBLIC_URL = (process.env.SOCKET_PUBLIC_URL || '').trim();
const TRUST_PROXY = process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true';

function parseCorsOrigins() {
  const raw = (process.env.CORS_ORIGIN || '').trim();
  if (!raw || raw === '*') return true;
  const list = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? list : true;
}

const app = express();
if (TRUST_PROXY || NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: parseCorsOrigins(),
    methods: ['GET', 'POST'],
  },
});
const MAX_PLAYERS = 10;
const GAME_DURATION_MS = 30_000;
const WORD_INTERVAL_MS = 1800;
const PRE_GAME_COUNTDOWN_MS = 3200;

const { GOOD_WORDS_LIST, BAD_WORDS_LIST } = require('./word-lists');
const GOOD_WORDS = new Set(GOOD_WORDS_LIST);
const BAD_WORDS = new Set(BAD_WORDS_LIST);
const ALL_WORDS = [...GOOD_WORDS, ...BAD_WORDS];

/** @type {Map<string, object>} */
const rooms = new Map();

/** e.g. PAZ123 — 3 letters + 3 digits */
function generateRoomCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const digits = '0123456789';
  let code = '';
  for (let i = 0; i < 3; i++) {
    code += letters[Math.floor(Math.random() * letters.length)];
  }
  for (let i = 0; i < 3; i++) {
    code += digits[Math.floor(Math.random() * digits.length)];
  }
  return code;
}

function createRoom(hostSocketId) {
  let code = generateRoomCode();
  while (rooms.has(code)) code = generateRoomCode();
  const room = {
    code,
    hostId: hostSocketId,
    players: new Map(),
    game: null,
    countdownTimer: null,
  };
  rooms.set(code, room);
  return room;
}

function buildLobbyPayload(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    players: [...room.players.values()].map((p) => ({ id: p.id, name: p.name })),
    maxPlayers: MAX_PLAYERS,
  };
}

function getRoom(code) {
  if (!code || typeof code !== 'string') return null;
  const normalized = code.trim().toUpperCase();
  return rooms.get(normalized) || null;
}

function clearRoomCountdown(room) {
  if (room.countdownTimer) {
    clearTimeout(room.countdownTimer);
    room.countdownTimer = null;
  }
}

function destroyRoomIfEmpty(room) {
  if (room.players.size === 0) {
    clearRoomCountdown(room);
    if (room.game?.wordTimer) clearInterval(room.game.wordTimer);
    if (room.game?.endTimer) clearTimeout(room.game.endTimer);
    rooms.delete(room.code);
  }
}

function leaveRoomSocket(socket, roomCode) {
  if (!roomCode) return;
  const room = getRoom(roomCode);
  socket.leave(roomCode);
  if (room) removePlayerFromRoom(socket.id, room);
}

function removePlayerFromRoom(socketId, room) {
  if (room.game?.phase === 'countdown') {
    clearRoomCountdown(room);
    room.game = null;
    io.to(room.code).emit('countdownCancelled');
  }
  const wasHost = room.hostId === socketId;
  room.players.delete(socketId);
  if (wasHost && room.players.size > 0) {
    room.hostId = room.players.keys().next().value;
  } else if (room.players.size === 0) {
    room.hostId = null;
  }
  if (room.game?.phase === 'playing') {
    io.to(room.code).emit('scoreboard', buildScoreboard(room));
  } else if (room.players.size > 0) {
    io.to(room.code).emit('lobby', buildLobbyPayload(room));
  }
  destroyRoomIfEmpty(room);
}

function buildScoreboard(room) {
  return [...room.players.values()]
    .map((p) => ({ id: p.id, name: p.name, score: p.score }))
    .sort((a, b) => b.score - a.score);
}

function pickRandomWord() {
  return ALL_WORDS[Math.floor(Math.random() * ALL_WORDS.length)];
}

function broadcastWord(room) {
  if (!room.game || room.game.phase !== 'playing') return;
  room.game.wordSeq += 1;
  room.game.currentWord = pickRandomWord();
  room.game.clickedThisWord = new Set();
  io.to(room.code).emit('word', {
    word: room.game.currentWord,
    seq: room.game.wordSeq,
    endsAt: room.game.endsAt,
  });
}

function endGame(room) {
  if (!room.game) return;
  if (room.game.wordTimer) clearInterval(room.game.wordTimer);
  room.game.wordTimer = null;
  if (room.game.endTimer) clearTimeout(room.game.endTimer);
  room.game.endTimer = null;
  room.game.phase = 'finished';
  const ranking = buildScoreboard(room);
  io.to(room.code).emit('gameOver', { ranking, durationMs: GAME_DURATION_MS });
  room.game = null;
}

function beginCountdown(room) {
  clearRoomCountdown(room);
  if (room.players.size === 0) return;
  if (room.game?.phase === 'playing') return;
  if (room.game?.phase === 'countdown') return;

  if (room.game?.wordTimer) clearInterval(room.game.wordTimer);
  if (room.game?.endTimer) clearTimeout(room.game.endTimer);

  room.game = { phase: 'countdown' };
  const endsAt = Date.now() + PRE_GAME_COUNTDOWN_MS;
  io.to(room.code).emit('preGameCountdown', {
    endsAt,
    durationMs: PRE_GAME_COUNTDOWN_MS,
  });

  room.countdownTimer = setTimeout(() => {
    room.countdownTimer = null;
    if (!rooms.has(room.code)) return;
    if (room.game?.phase !== 'countdown') return;
    room.game = null;
    startGameActual(room);
  }, PRE_GAME_COUNTDOWN_MS);
}

function startGameActual(room) {
  if (room.players.size === 0) return;
  if (room.game?.phase === 'playing') return;

  if (room.game?.wordTimer) clearInterval(room.game.wordTimer);
  if (room.game?.endTimer) clearTimeout(room.game.endTimer);

  for (const p of room.players.values()) {
    p.score = 0;
  }

  const endsAt = Date.now() + GAME_DURATION_MS;
  room.game = {
    phase: 'playing',
    endsAt,
    wordSeq: 0,
    currentWord: null,
    clickedThisWord: new Set(),
    wordTimer: null,
    endTimer: null,
  };

  broadcastWord(room);
  room.game.wordTimer = setInterval(() => broadcastWord(room), WORD_INTERVAL_MS);

  room.game.endTimer = setTimeout(() => endGame(room), GAME_DURATION_MS);

  io.to(room.code).emit('gameStart', {
    endsAt,
    durationMs: GAME_DURATION_MS,
    goodWords: [...GOOD_WORDS],
    badWords: [...BAD_WORDS],
  });
  io.to(room.code).emit('scoreboard', buildScoreboard(room));
}

app.get('/health', (_req, res) => {
  res.status(200).json({
    ok: true,
    uptime: process.uptime(),
    env: NODE_ENV,
  });
});

app.get('/socket-config.js', (_req, res) => {
  res.type('application/javascript');
  res.set(
    'Cache-Control',
    SOCKET_PUBLIC_URL ? 'public, max-age=120' : 'no-store, max-age=0'
  );
  res.send(
    `window.__GOOD_WORDS_SOCKET_URL__=${JSON.stringify(SOCKET_PUBLIC_URL)};\n`
  );
});

app.use(express.static(path.join(__dirname, 'public')));

io.on('connection', (socket) => {
  let currentRoomCode = null;

  socket.on('createRoom', (payload, ack) => {
    const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
    if (!name || name.length > 20) {
      ack?.({ ok: false, error: 'Nome inválido (1–20 caracteres).' });
      return;
    }
    if (currentRoomCode) {
      leaveRoomSocket(socket, currentRoomCode);
      currentRoomCode = null;
    }
    const room = createRoom(socket.id);
    room.players.set(socket.id, { id: socket.id, name, score: 0 });
    socket.join(room.code);
    currentRoomCode = room.code;
    ack?.({ ok: true, code: room.code });
    io.to(room.code).emit('lobby', buildLobbyPayload(room));
  });

  socket.on('leaveRoom', (ack) => {
    if (currentRoomCode) {
      leaveRoomSocket(socket, currentRoomCode);
      currentRoomCode = null;
    }
    ack?.({ ok: true });
  });

  socket.on('joinRoom', (payload, ack) => {
    const code = typeof payload?.code === 'string' ? payload.code.trim().toUpperCase() : '';
    const name = typeof payload?.name === 'string' ? payload.name.trim() : '';
    if (!name || name.length > 20) {
      ack?.({ ok: false, error: 'Nome inválido (1–20 caracteres).' });
      return;
    }
    const room = getRoom(code);
    if (!room) {
      ack?.({ ok: false, error: 'Sala não encontrada.' });
      return;
    }
    if (room.players.size >= MAX_PLAYERS) {
      ack?.({ ok: false, error: 'Sala cheia (máx. 10 jogadores).' });
      return;
    }
    if (room.game?.phase === 'playing' || room.game?.phase === 'countdown') {
      ack?.({
        ok: false,
        error:
          room.game?.phase === 'countdown'
            ? 'Contagem para começar. Tente de novo em instantes.'
            : 'Partida em andamento. Tente outra sala.',
      });
      return;
    }
    if (currentRoomCode && currentRoomCode !== room.code) {
      leaveRoomSocket(socket, currentRoomCode);
      currentRoomCode = null;
    }
    if (room.players.has(socket.id)) {
      ack?.({ ok: false, error: 'Você já está nesta sala.' });
      return;
    }
    room.players.set(socket.id, { id: socket.id, name, score: 0 });
    socket.join(room.code);
    currentRoomCode = room.code;
    ack?.({ ok: true, code: room.code });
    io.to(room.code).emit('lobby', buildLobbyPayload(room));
  });

  socket.on('startGame', (ack) => {
    const room = currentRoomCode ? getRoom(currentRoomCode) : null;
    if (!room || !room.players.has(socket.id)) {
      ack?.({ ok: false, error: 'Não está em uma sala.' });
      return;
    }
    if (room.hostId !== socket.id) {
      ack?.({ ok: false, error: 'Apenas o anfitrião pode iniciar o jogo.' });
      return;
    }
    if (room.game?.phase === 'playing') {
      ack?.({ ok: false, error: 'Jogo já começou.' });
      return;
    }
    if (room.game?.phase === 'countdown') {
      ack?.({ ok: false, error: 'A contagem já começou.' });
      return;
    }
    beginCountdown(room);
    ack?.({ ok: true });
  });

  socket.on('clickWord', (payload) => {
    const room = currentRoomCode ? getRoom(currentRoomCode) : null;
    if (!room || !room.game || room.game.phase !== 'playing') return;

    const seq = payload?.seq;
    const word = payload?.word;
    if (seq !== room.game.wordSeq || word !== room.game.currentWord) return;
    if (room.game.clickedThisWord.has(socket.id)) return;

    room.game.clickedThisWord.add(socket.id);
    const player = room.players.get(socket.id);
    if (!player) return;

    if (GOOD_WORDS.has(word)) player.score += 1;
    else if (BAD_WORDS.has(word)) player.score -= 1;

    io.to(room.code).emit('scoreboard', buildScoreboard(room));
    io.to(room.code).emit('clickAck', { playerId: socket.id, word, seq });
  });

  socket.on('disconnect', () => {
    if (!currentRoomCode) return;
    const room = getRoom(currentRoomCode);
    if (!room) return;
    removePlayerFromRoom(socket.id, room);
    currentRoomCode = null;
  });
});

server.listen(PORT, () => {
  console.log(`Good Words listening on port ${PORT} (${NODE_ENV})`);
  if (SOCKET_PUBLIC_URL) {
    console.log(`SOCKET_PUBLIC_URL is set (split / CDN UI deploy)`);
  }
});
