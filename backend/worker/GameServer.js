import { DurableObject } from 'cloudflare:workers';
import { createCompatDb } from '../sql/compat.js';
import { createDoSqlDriver } from './doSqlDriver.js';
import Database from '../database.js';
import { createHub } from '../realtime/hub.js';
import { createRouter, handleFetch } from '../http/router.js';
import { createGameServer } from '../gameServer.js';
import { createBrainLink } from '../queueBot/brainLink.js';

export class GameServer extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // The brain link (owner's PC on /brain) uses the hibernation API so it never keeps this object awake;
    // its 'ping' keep-alives are answered by Cloudflare without waking it.
    this.brainLink = createBrainLink({
      serverCommit: env.DEPLOY_COMMIT,
      brainKey: env.BRAIN_KEY,
      log: (m) => console.log('[brain]', m),
    });
    this.brainConns = new Map(); // WebSocket -> link connection
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    // On wake from hibernation the constructor runs again: re-attach the brain socket that is still open.
    for (const ws of ctx.getWebSockets('brain')) this.attachBrain(ws);
    this.ready = ctx.blockConcurrencyWhile(async () => {
      const driver = createDoSqlDriver(ctx.storage.sql);
      const database = new Database(createCompatDb(driver));
      this.io = createHub();
      this.router = createRouter();
      this.server = await createGameServer({
        io: this.io,
        router: this.router,
        database,
        // BOT_QUEUE 'on' seats queue bots (BOT_MATCH_LIMIT at once, default 12); DEPLOY_COMMIT is checked by the link
        env: {
          ADMIN_PASSWORD: env.ADMIN_PASSWORD,
          BOT_QUEUE: env.BOT_QUEUE,
          BOT_MATCH_LIMIT: env.BOT_MATCH_LIMIT,
          DEPLOY_COMMIT: env.DEPLOY_COMMIT,
        },
        brainLink: this.brainLink,
      });
    });
  }

  async fetch(request) {
    await this.ready;
    const url = new URL(request.url);
    if (url.pathname === '/ws' && request.headers.get('Upgrade') === 'websocket') {
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      server.accept();
      const conn = this.io.attach({
        send: (t) => server.send(t),
        close: (c, r) => server.close(c ?? 1000, r),
      });
      server.addEventListener('message', (ev) => {
        if (typeof ev.data === 'string') conn.receive(ev.data);
      });
      server.addEventListener('close', () => conn.closed());
      server.addEventListener('error', () => conn.closed());
      return new Response(null, { status: 101, webSocket: client });
    }
    if (url.pathname === '/brain') {
      if (!this.env.BRAIN_KEY) return new Response('Not found', { status: 404 });
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected websocket', { status: 426 });
      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      // The key is checked in the hello message (brainLink.js), not here.
      this.ctx.acceptWebSocket(server, ['brain']);
      server.serializeAttachment({ authed: false, ready: false });
      this.attachBrain(server);
      return new Response(null, { status: 101, webSocket: client });
    }
    return handleFetch(this.router, request);
  }

  attachBrain(ws) {
    const conn = this.brainLink.attach(
      (t) => ws.send(t),
      (c, r) => {
        // A replaced or refused socket keeps nothing across hibernation, so a wake never makes it current again
        try { ws.serializeAttachment({}); } catch (_) { /* already closed */ }
        try { ws.close(c, r); } catch (_) { /* already closed */ }
        this.brainConns.delete(ws);
      },
      ws.deserializeAttachment() || {},
    );
    this.brainConns.set(ws, conn);
    return conn;
  }

  // Hibernation handlers. Only sockets accepted with acceptWebSocket reach these (player sockets on /ws use
  // server.accept() and their own listeners), and only brain sockets are accepted that way.
  isBrain(ws) {
    return this.ctx.getTags(ws).includes('brain');
  }

  async webSocketMessage(ws, message) {
    await this.ready;
    if (!this.isBrain(ws)) return;
    const conn = this.brainConns.get(ws) || this.attachBrain(ws);
    if (typeof message === 'string') conn.receive(message);
    try { ws.serializeAttachment(conn.state()); } catch (_) { /* socket already closed */ }
  }

  async webSocketClose(ws, code, reason) {
    await this.ready;
    if (!this.isBrain(ws)) return;
    this.brainConns.get(ws)?.closed();
    this.brainConns.delete(ws);
    try { ws.close(code, reason); } catch (_) { /* already closed, or a reserved code */ }
  }

  async webSocketError(ws) {
    await this.ready;
    if (!this.isBrain(ws)) return;
    this.brainConns.get(ws)?.closed();
    this.brainConns.delete(ws);
  }
}
