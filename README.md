# UNO Advanced (Self-Hosted)

A polished, mobile-friendly, self-hosted UNO for up to **20 players** with:
- Invite **link** + **QR** sharing
- **In-game chat**
- **+2/+4 stacking**
- **Wild +4 challenge**
- **Spectator mode**
- **Round scoring** (resets with lobby)
- **Persistent lobbies** (resume if server restarts mid-game)

## Quick Start
1. Install Node.js (v16+ recommended)
2. Extract this zip
3. In the folder:
   ```bash
   npm install
   npm start
   ```
4. Open `http://localhost:3000`

### Hosting Tips
- LAN play: share your LAN IP, e.g., `http://192.168.1.50:3000`
- Internet play: forward TCP port **3000** (or deploy to a VPS).

### Features & House Rules
- Stacking: play another `+2`/`+4` to pass accumulated draw
- Challenge: after a `Wild +4`, the next player can **challenge**. If the +4 was illegal (the player could have followed color), the original player draws 4; otherwise challenger draws **6**
- Draw-one rule: if you can’t play, **Draw 1**; if it plays, you may play it; else pass turn
- No skip-on-zero or custom variants (kept simple and classic)

### Persistence
- Rooms and game state are saved to `rooms.json`
- After a restart, rooms load and continue; players simply rejoin the same room with the **same name** to reclaim their seat
- **Scoreboard resets** when host presses **Reset Lobby**

