# Ultimate Motorsport multiplayer server

This is the room-code WebSocket backend for the Vercel-hosted game.

## Deploy with Render

1. In Render, choose **New → Blueprint**.
2. Connect the GitHub repository `KKR125/Helpingheartultimatemotorsport`.
3. Select the `preview` branch.
4. Render reads the root `render.yaml` and creates the free Singapore Node.js Web Service.
5. Wait until the service is **Live**, then open its `/health` URL. It should return JSON with `"ok":true`.

The game client currently expects:

`wss://helpingheart-ultimate-motorsport-mp.onrender.com/ws`

If Render assigns a different `onrender.com` hostname, update `MP_SERVER` in the game's `index.html` to that hostname plus `/ws`, then redeploy the Vercel preview.

## Behaviour

- Server-generated six-character room codes.
- Host and join flow; maximum six real players per room.
- Only the host chooses the track/lap count and starts or restarts the race.
- Live player state is broadcast over WebSockets.
- A joining real player replaces one AI opponent on each player's screen.
- No Firebase, Supabase, database, or account system is used.

Free Render services can sleep when unused. The client sends a lightweight heartbeat while connected; the first connection after a long idle period can still take time to wake.
