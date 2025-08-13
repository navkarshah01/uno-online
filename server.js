const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const { customAlphabet } = require('nanoid');
const QRCode = require('qrcode');
const fs = require('fs');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const nanoid = customAlphabet('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 6);
const SAVE_FILE = path.join(__dirname, 'rooms.json');

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function makeDeck() {
  const colors = ['red', 'yellow', 'green', 'blue'];
  const deck = [];
  colors.forEach(color => {
    deck.push({ type: 'number', color, value: 0 });
    for (let i = 1; i <= 9; i++) {
      deck.push({ type: 'number', color, value: i });
      deck.push({ type: 'number', color, value: i });
    }
    for (let i = 0; i < 2; i++) {
      deck.push({ type: 'skip', color });
      deck.push({ type: 'reverse', color });
      deck.push({ type: 'draw2', color });
    }
  });
  for (let i = 0; i < 4; i++) deck.push({ type: 'wild' });
  for (let i = 0; i < 4; i++) deck.push({ type: 'wild4' });
  return deck;
}
function shuffle(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
}
function freshState() {
  const deck = makeDeck();
  shuffle(deck);
  let first = deck.pop();
  while (first.type === 'wild4') { deck.unshift(first); shuffle(deck); first = deck.pop(); }
  return {
    players: [], // {name, id, spectator}
    hands: {},   // name -> cards[]
    drawPile: deck,
    discardPile: [first],
    currentColor: first.color || null,
    currentPlayer: 0,
    direction: 1,
    started: false,
    hostName: null,
    unoDeclared: [],
    pendingDraw: 0,
    stackingType: null, // 'draw2' or 'wild4' when stacking is active
    chat: [], // {name, text, ts}
    scores: {}, // name -> number
    wild4Pending: null // {by: name} if challenge prompt is open to next player
  };
}
function canPlay(card, top, currentColor) {
  if (!card) return false;
  if (card.type === 'wild' || card.type === 'wild4') return true;
  if (top.type === 'wild' || top.type === 'wild4') return card.color === currentColor;
  if (card.color === top.color) return true;
  if (card.type === 'number' && top.type === 'number' && card.value === top.value) return true;
  if (card.type !== 'number' && card.type === top.type) return true;
  return false;
}
function nextIndex(state, steps = 1) {
  const n = state.players.filter(p=>!p.spectator).length;
  if (n === 0) return 0;
  const curIdx = state.currentPlayer;
  let i = curIdx;
  let moved = 0;
  while (moved < steps) {
    i = (i + state.direction + state.players.length) % state.players.length;
    if (!state.players[i].spectator) moved++;
  }
  return i;
}
function reshuffleIfNeeded(state) {
  if (state.drawPile.length === 0) {
    const top = state.discardPile.pop();
    state.drawPile = state.discardPile;
    shuffle(state.drawPile);
    state.discardPile = [top];
  }
}
function drawOne(state, name) {
  reshuffleIfNeeded(state);
  const card = state.drawPile.pop();
  state.hands[name].push(card);
  return card;
}
function topDiscard(state){ return state.discardPile[state.discardPile.length-1]; }
function publicPlayers(state){
  return state.players.map(p => ({
    name: p.name, id: p.id || null, spectator: !!p.spectator,
    count: state.hands[p.name]?.length || 0, isHost: state.hostName === p.name
  }));
}
function scoreOfCard(c){
  if (c.type === 'number') return c.value;
  if (c.type === 'wild' || c.type === 'wild4') return 50;
  return 20; // skip, reverse, draw2
}
function saveAll(){
  const serializable = {};
  for (const [roomId, s] of rooms.entries()){
    serializable[roomId] = JSON.parse(JSON.stringify(s));
    // strip volatile socket ids
    serializable[roomId].players.forEach(p => { p.id = null; });
  }
  fs.writeFileSync(SAVE_FILE, JSON.stringify(serializable, null, 2));
}
function loadAll(){
  try{
    const data = JSON.parse(fs.readFileSync(SAVE_FILE, 'utf-8'));
    for (const roomId of Object.keys(data)){
      rooms.set(roomId, data[roomId]);
    }
  }catch(e){ /* ignore */ }
}

const rooms = new Map();
loadAll();

function broadcast(roomId){
  const state = rooms.get(roomId);
  if (!state) return;
  for (const p of state.players){
    const socket = p.id ? io.sockets.sockets.get(p.id) : null;
    if (!socket) continue;
    socket.emit('state', {
      you: p.name,
      roomId,
      started: state.started,
      players: publicPlayers(state),
      top: topDiscard(state),
      currentColor: state.currentColor,
      yourHand: state.hands[p.name] || [],
      currentPlayerName: state.players[state.currentPlayer]?.name,
      direction: state.direction,
      pendingDraw: state.pendingDraw,
      stackingType: state.stackingType,
      wild4Pending: state.wild4Pending,
      scores: state.scores,
      chat: state.chat.slice(-100)
    });
  }
}

app.post('/api/create', (req, res) => {
  const roomId = nanoid();
  const s = freshState();
  rooms.set(roomId, s);
  saveAll();
  res.json({ roomId });
});

app.get('/api/qr/:roomId', async (req, res) => {
  const { roomId } = req.params;
  const proto = req.headers['x-forwarded-proto'] || (req.secure ? 'https' : 'http');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  const url = `${proto}://${host}/room/${roomId}`;
  try {
    const dataUrl = await QRCode.toDataURL(url, { margin: 1, scale: 8 });
    const base64 = dataUrl.split(',')[1];
    const img = Buffer.from(base64, 'base64');
    res.setHeader('Content-Type', 'image/png');
    res.send(img);
  } catch (e) {
    res.status(500).json({ error: 'QR generation failed' });
  }
});

app.get('/room/:roomId', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'room.html'));
});

io.on('connection', (socket)=>{
  socket.on('joinRoom', ({roomId, name, spectator}) => {
    const state = rooms.get(roomId);
    if (!state) { socket.emit('errorMsg', 'Room not found'); return; }
    if (state.players.filter(p=>!p.spectator).length >= 20 && !spectator){
      socket.emit('errorMsg', 'Room full (20 players)'); return;
    }
    name = (name||'').trim();
    if (!name) { socket.emit('errorMsg','Enter a valid name'); return; }

    // existing connected duplicate?
    if (state.players.some(p=>p.name.toLowerCase()===name.toLowerCase() && p.id)){
      socket.emit('errorMsg','Name already in use'); return;
    }
    // reclaim seat or add
    let player = state.players.find(p=>p.name.toLowerCase()===name.toLowerCase());
    if (!player){
      player = { name, id: socket.id, spectator: !!spectator };
      state.players.push(player);
      state.hands[name] = [];
      if (!state.hostName) state.hostName = name;
      if (!state.scores[name]) state.scores[name] = 0;
    } else {
      player.id = socket.id;
      player.spectator = !!spectator;
      if (!state.hands[name]) state.hands[name] = [];
      if (!state.scores[name]) state.scores[name] = 0;
    }
    socket.data.roomId = roomId;
    socket.data.name = name;
    socket.join(roomId);
    saveAll();
    broadcast(roomId);
  });

  socket.on('leaveRoom', ()=>{
    const { roomId, name } = socket.data;
    const state = rooms.get(roomId);
    if (!state) return;
    const idx = state.players.findIndex(p=>p.name===name);
    if (idx !== -1){
      state.players[idx].id = null;
      saveAll();
      broadcast(roomId);
    }
  });

  socket.on('requestQR', ()=>{
    const roomId = socket.data.roomId;
    if (!roomId) return;
    const proto = socket.handshake.headers['x-forwarded-proto'] || (socket.request.connection.encrypted ? 'https' : 'http');
    const host = socket.handshake.headers['x-forwarded-host'] || socket.handshake.headers.host;
    const url = `${proto}://${host}/room/${roomId}`;
    QRCode.toDataURL(url, { margin:1, scale:8 }).then(dataUrl=>{
      socket.emit('qrDataUrl', dataUrl);
    }).catch(()=> socket.emit('errorMsg','Failed to generate QR'));
  });

  socket.on('startGame', ()=>{
    const { roomId, name } = socket.data;
    const s = rooms.get(roomId);
    if (!s) return;
    if (name !== s.hostName) { socket.emit('errorMsg','Only host can start'); return; }
    if (s.players.filter(p=>!p.spectator).length < 2) { socket.emit('errorMsg','Need at least 2 players'); return; }

    // fresh round but keep scores
    const keepScores = {...s.scores};
    const playersOrder = s.players;
    const newState = freshState();
    newState.players = playersOrder;
    newState.hostName = s.hostName;
    newState.scores = keepScores;
    // initialize hands for non-spectators
    for (const p of newState.players){
      newState.hands[p.name] = [];
    }
    // deal 7
    for (let r=0;r<7;r++){
      for (const p of newState.players){
        if (p.spectator) continue;
        drawOne(newState, p.name);
      }
    }
    // apply first card effects
    const first = topDiscard(newState);
    if (first.type === 'reverse' && newState.players.filter(p=>!p.spectator).length>2){
      newState.direction *= -1;
    } else if (first.type === 'skip'){
      newState.currentPlayer = nextIndex(newState, 1);
    } else if (first.type === 'draw2'){
      const victim = newState.players[newState.currentPlayer];
      if (!victim.spectator){
        drawOne(newState, victim.name);
        drawOne(newState, victim.name);
        newState.currentPlayer = nextIndex(newState, 1);
      }
    } else if (first.type === 'wild'){
      newState.currentColor = null;
    }
    newState.started = true;
    rooms.set(roomId, newState);
    saveAll();
    broadcast(roomId);
  });

  socket.on('resetLobby', ()=>{
    const { roomId, name } = socket.data;
    const s = rooms.get(roomId);
    if (!s || name !== s.hostName) return;
    const players = s.players;
    const fresh = freshState();
    fresh.players = players;
    fresh.hostName = s.hostName;
    fresh.scores = {}; // reset scores
    rooms.set(roomId, fresh);
    saveAll();
    broadcast(roomId);
  });

  socket.on('setColor', (color)=>{
    const { roomId } = socket.data;
    const s = rooms.get(roomId);
    if (!s) return;
    const valid = ['red','yellow','green','blue'];
    if (!valid.includes(color)) return;
    const current = s.players[s.currentPlayer];
    if (!current || current.id !== socket.id) return;
    const top = topDiscard(s);
    if (top.type==='wild' || top.type==='wild4'){
      s.currentColor = color;
      saveAll();
      broadcast(roomId);
    }
  });

  socket.on('sayUno', ()=>{
    const { roomId, name } = socket.data;
    const s = rooms.get(roomId); if (!s) return;
    if (!s.unoDeclared.includes(name)) s.unoDeclared.push(name);
    broadcast(roomId);
  });

  socket.on('chat', (text)=>{
    const { roomId, name } = socket.data;
    const s = rooms.get(roomId); if (!s) return;
    text = (''+text).slice(0,300);
    s.chat.push({ name, text, ts: Date.now() });
    s.chat = s.chat.slice(-200);
    saveAll();
    io.to(roomId).emit('chatUpdate', s.chat.slice(-100));
  });

  socket.on('playCard', (payload)=>{
    const { roomId, name } = socket.data;
    const s = rooms.get(roomId); if (!s || !s.started) return;
    const current = s.players[s.currentPlayer];
    if (!current || current.name !== name) { socket.emit('errorMsg','Not your turn'); return; }
    const hand = s.hands[name];
    const idx = hand.findIndex(c => JSON.stringify(c) === JSON.stringify(payload));
    if (idx === -1) { socket.emit('errorMsg','Card not in your hand'); return; }

    const top = topDiscard(s);

    // Stacking rule: if there is pendingDraw >0, only allow stacking same type (+2 or +4) by current player
    if (s.pendingDraw > 0){
      const canStack = (payload.type === s.stackingType);
      if (!canStack){
        socket.emit('errorMsg', `You must play another ${s.stackingType === 'draw2' ? '+2' : '+4'} or draw ${s.pendingDraw}`);
        return;
      }
    } else {
      if (!canPlay(payload, top, s.currentColor)){
        socket.emit('errorMsg','Invalid move'); return;
      }
    }

    // play card
    const [card] = hand.splice(idx,1);
    s.discardPile.push(card);

    if (card.type === 'wild' || card.type === 'wild4'){
      s.currentColor = null; // wait for setColor
      if (card.type === 'wild4'){
        s.pendingDraw += 4;
        s.stackingType = 'wild4';
        s.wild4Pending = { by: name }; // allow next player to challenge
      }
    } else {
      s.currentColor = card.color;
      if (card.type === 'reverse'){
        const activeCount = s.players.filter(p=>!p.spectator).length;
        if (activeCount === 2){
          s.currentPlayer = nextIndex(s, 1);
        } else {
          s.direction *= -1;
        }
      } else if (card.type === 'skip'){
        s.currentPlayer = nextIndex(s, 1);
      } else if (card.type === 'draw2'){
        s.pendingDraw += 2;
        s.stackingType = 'draw2';
      }
    }

    // UNO check
    if (s.hands[name].length === 1 && !s.unoDeclared.includes(name)){
      io.to(roomId).emit('errorMsg', '⚠️ Someone forgot to press UNO! (penalty may apply)');
    }

    // Win condition
    if (s.hands[name].length === 0){
      // scoring
      let roundPoints = 0;
      for (const p of s.players){
        if (p.spectator) continue;
        if (p.name === name) continue;
        const cards = s.hands[p.name] || [];
        for (const c of cards) roundPoints += scoreOfCard(c);
      }
      s.scores[name] = (s.scores[name]||0) + roundPoints;
      io.to(roomId).emit('gameOver', { winnerName: name, roundPoints, scores: s.scores });

      // new round keep scores
      const keepScores = {...s.scores};
      const playersOrder = s.players;
      const newState = freshState();
      newState.players = playersOrder;
      newState.hostName = s.hostName;
      newState.scores = keepScores;
      for (const p of newState.players){ newState.hands[p.name] = []; }
      for (let r=0;r<7;r++){
        for (const p of newState.players){ if (!p.spectator) drawOne(newState, p.name); }
      }
      rooms.set(roomId, newState);
      saveAll();
      broadcast(roomId);
      return;
    }

    // advance to next player
    s.currentPlayer = nextIndex(s, 1);

    // wild4 challenge window: only open until next player action
    saveAll();
    broadcast(roomId);
  });

  socket.on('challengeWild4', ()=>{
    const { roomId, name } = socket.data;
    const s = rooms.get(roomId); if (!s) return;
    if (!s.wild4Pending) { socket.emit('errorMsg','No +4 to challenge'); return; }

    // challenger must be the current player (the one who would draw)
    const current = s.players[s.currentPlayer];
    if (!current || current.name !== name){ socket.emit('errorMsg','Not your turn to challenge'); return; }

    const by = s.wild4Pending.by;
    const byHand = s.hands[by] || [];
    // Was +4 legal? It is illegal if the player had a card of the previous color to play.
    // Determine previous color: if top before wild4 was a color, it's in discardPile[-2] or currentColor before play is unknown here.
    // Approximation: look at discardPile[-2] and if it's colorized, that's the color that should have been followed.
    const prev = s.discardPile[s.discardPile.length - 2];
    let prevColor = prev && (prev.type==='wild'||prev.type==='wild4') ? s.currentColor : (prev ? prev.color : null);

    let couldFollow = false;
    if (prev){
      for (const c of byHand){
        if (c.type==='wild' || c.type==='wild4') continue;
        if (c.color === (prev.color || s.currentColor)) { couldFollow = true; break; }
        if (prev.type==='number' && c.type==='number' && c.value===prev.value) { couldFollow = true; break; }
        if (prev.type!=='number' && c.type===prev.type) { couldFollow = true; break; }
      }
    }

    if (couldFollow){
      // Wild4 was illegal: original player draws 4
      for (let i=0;i<4;i++) drawOne(s, by);
      s.pendingDraw = 0;
      s.stackingType = null;
      s.wild4Pending = null;
      // turn stays with challenger (they proceed)
    } else {
      // Challenge failed: challenger draws +6
      for (let i=0;i<6;i++) drawOne(s, current.name);
      s.pendingDraw = 0;
      s.stackingType = null;
      s.wild4Pending = null;
      // challenger turn is skipped
      s.currentPlayer = nextIndex(s, 1);
    }
    saveAll();
    broadcast(roomId);
  });

  socket.on('drawCard', ()=>{
    const { roomId, name } = socket.data;
    const s = rooms.get(roomId); if (!s || !s.started) return;
    const current = s.players[s.currentPlayer];
    if (!current || current.name !== name) { socket.emit('errorMsg','Not your turn'); return; }

    // If pending draw, draw them and pass
    if (s.pendingDraw > 0){
      for (let i=0;i<s.pendingDraw;i++) drawOne(s, name);
      s.pendingDraw = 0;
      s.stackingType = null;
      s.wild4Pending = null;
      s.currentPlayer = nextIndex(s, 1);
      s.unoDeclared = s.unoDeclared.filter(x=>x!==name);
      saveAll(); broadcast(roomId); return;
    }

    const card = drawOne(s, name);
    const can = canPlay(card, topDiscard(s), s.currentColor);
    io.to(roomId).emit('infoMsg', `${name} drew a card`);
    const sock = io.sockets.sockets.get(current.id);
    if (sock) sock.emit('drawResult', { card, canPlay: can });
    saveAll();
    broadcast(roomId);
    if (!can){
      s.currentPlayer = nextIndex(s, 1);
      s.unoDeclared = s.unoDeclared.filter(x=>x!==name);
      saveAll(); broadcast(roomId);
    }
  });

  socket.on('endTurn', ()=>{
    const { roomId, name } = socket.data;
    const s = rooms.get(roomId); if (!s) return;
    const current = s.players[s.currentPlayer];
    if (!current || current.name !== name) return;

    // penalty for missing UNO
    if (s.hands[name].length === 1 && !s.unoDeclared.includes(name)){
      drawOne(s, name); drawOne(s, name);
    }
    s.unoDeclared = s.unoDeclared.filter(x=>x!==name);
    s.currentPlayer = nextIndex(s, 1);
    saveAll(); broadcast(roomId);
  });

  socket.on('kick', (nameToKick)=>{
    const { roomId, name } = socket.data;
    const s = rooms.get(roomId); if (!s) return;
    if (name !== s.hostName) return;
    const idx = s.players.findIndex(p=>p.name===nameToKick);
    if (idx !== -1){
      const victim = s.players[idx];
      s.players.splice(idx,1);
      delete s.hands[nameToKick];
      delete s.scores[nameToKick];
      if (victim.id){
        const vsock = io.sockets.sockets.get(victim.id);
        if (vsock){ vsock.leave(roomId); vsock.emit('errorMsg','You were removed by host'); }
      }
      if (s.players.length>0 && s.hostName===nameToKick) s.hostName = s.players[0].name;
      saveAll(); broadcast(roomId);
    }
  });

  socket.on('disconnect', ()=>{
    const { roomId, name } = socket.data || {};
    if (!roomId || !name) return;
    const s = rooms.get(roomId); if (!s) return;
    const p = s.players.find(p=>p.name===name);
    if (p) p.id = null;
    saveAll();
  });
});

server.listen(PORT, ()=>{
  console.log(`UNO Advanced running on http://localhost:${PORT}`);
});
