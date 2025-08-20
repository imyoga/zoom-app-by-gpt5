# Local Zoom-Like Meeting App

A minimal local-network WebRTC meeting demo (no auth, no TURN) built with:

- Backend: Node + Express + Socket.IO (signaling only)
- Frontend: Vanilla HTML/CSS/JS (served statically from `node-express-backend/public`)
- Features: multi‑party audio/video, chat, mute/unmute, video on/off, screen share (single stream), speaking indicator, host end-room, parallel meetings, JSON-based real‑time meeting tracking, lightweight admin dashboard.

## How It Works

1. Host clicks "Create Meeting" -> backend returns a `roomId`.
2. Host shares `roomId` (or full URL with `?room=ID`) on LAN.
3. Joining peers enter the ID and establish peer connections via Socket.IO signaling and WebRTC (STUN only).
4. Media streams are exchanged directly P2P (no media server). Host status tracked server-side. Multiple rooms can exist simultaneously.
5. A JSON file (`/db/meeting-tracking.json`) is updated on every create/join/leave/end for observability.
6. Admin dashboard (`/admin.html`) polls `/api/meetings` to display active meeting stats.

## Limitations / Notes

- STUN only: If peers are behind symmetric NAT without hairpin, connections may fail; works best on same Wi‑Fi.
- No TURN, recording, pagination, moderation, or security.
- In-memory room store (WebRTC state) – restarting server clears active connections, but historical metadata persists in the JSON file until host ends (ended timestamp stored).
- Screen share replaces your camera stream for others (simple track replace).

## Setup

Install dependencies (backend only):

```powershell
cd node-express-backend
npm install
npm run start
```

By default server runs on `http://localhost:4000`.

Frontend is served automatically at `http://localhost:4000/` once the backend starts (index, styles, app.js in `public/`).

On other LAN devices, open: `http://<HOST_MACHINE_IP>:4000/`.

## Creating / Joining

- Host: Click Create Meeting. Copy the Room ID displayed in header (Room: <ID>) or build URL `http://<HOST_IP>:5173/?room=<ID>`.
- Guest: Enter the Room ID and join.

## Admin / Monitoring

- Visit `http://localhost:4000/admin.html` to see live summary of all active meetings and participants.
- Raw API: `GET /api/meetings` returns JSON with active meeting objects (`roomId`, host, participants, timestamps).

## Ending

When host leaves or closes browser, all participants receive "room-ended" and session refreshes. The meeting entry in tracking JSON gets an `ended` timestamp.

## Future Enhancements

- Add TURN (e.g., using a public coturn) for robust connectivity.
- Replace mesh with SFU (mediasoup / ion-sfu) for scaling > 5 participants.
- Add lobby + password, raise hand, selective simulcast, stats panel.

Enjoy experimenting! This is intentionally compact yet featureful for learning.
