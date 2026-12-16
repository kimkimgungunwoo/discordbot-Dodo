import { MarbleStore } from "./augment-marble-store.js";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { RelayRoom } from "./volleyball-room.js";
import { validDefinition, type Peer } from "./protocol.js";
import { identity, member, DiscordRateLimitError } from "./auth.js";
import { OmokRoom } from "./omok-room.js";
import { RockRunRoom } from "./rock-run-room.js";
import { ArrowDodgeRoom } from "./arrow-dodge-room.js";
import { BombBattleRoom } from "./bomb-battle-room.js";
import { AugmentMarbleRoom } from "./augment-marble-room.js";
import { RummikubRoom } from "./rummikub-room.js";

import { PathRoom } from "./pathblock-room.js";
import { OthelloRoom } from "./othello-room.js";

import { AlkkagiRoom } from "./alkkagi-room.js";

const secret = process.env.ACTIVITY_INTERNAL_SECRET ?? "";
const clientId = process.env.DISCORD_CLIENT_ID ?? "";
const rooms = new Map<string, RelayRoom>();
const marbleStore = new MarbleStore(process.env.MARBLE_STATE_DIR ?? ".state/augment-marble");
for (const saved of marbleStore.load()) {
  if (rooms.size >= 200) break;
  const room = new AugmentMarbleRoom(saved.definition, undefined, marbleStore);
  room.restore(saved); rooms.set(saved.definition.roomId, room);
}
const rematches = new Map<string, Promise<any>>();
function internal(req: IncomingMessage) {
  const supplied = Buffer.from(req.headers.authorization ?? "");
  const expected = Buffer.from("Bearer " + secret);
  return secret.length >= 32 && supplied.length === expected.length && timingSafeEqual(supplied, expected);
}
async function body(req: IncomingMessage) {
  let data = "";
  for await (const chunk of req) {
    data += chunk;
    if (Buffer.byteLength(data) > 8192) throw new Error("요청이 너무 큽니다.");
  }
  return JSON.parse(data);
}
function json(res: ServerResponse, code: number, value: unknown) {
  res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(value));
}
export const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://server");
    if (url.pathname === "/health") return json(res, 200, { ok: true });
    if (url.pathname === "/api/config") return json(res, 200, { clientId });
    if (req.method === "DELETE" && url.pathname === "/internal/game-sessions") {
      if (!internal(req)) return json(res, 401, { error: "Unauthorized" });
      const value = await body(req);
      if (typeof value.roomId !== "string") return json(res, 400, { error: "Invalid room" });
      rooms.get(value.roomId)?.broadcast({ type: "ROOM_CLOSED", message: "방장이 방을 닫았습니다." });
      const closing = rooms.get(value.roomId);
      if (closing instanceof AugmentMarbleRoom || closing instanceof RummikubRoom || closing instanceof BombBattleRoom) closing.abort("방장이 방을 닫았습니다.");
      if (closing instanceof OmokRoom || closing instanceof PathRoom || closing instanceof OthelloRoom || closing instanceof AlkkagiRoom || closing instanceof AugmentMarbleRoom || closing instanceof RummikubRoom || closing instanceof BombBattleRoom) closing.dispose();
      if (closing instanceof AugmentMarbleRoom) closing.forget();
      rooms.delete(value.roomId); marbleStore.remove(value.roomId);
      return json(res, 200, { ok: true });
    }
    if (req.method === "POST" && url.pathname === "/internal/game-sessions") {
      if (!internal(req)) return json(res, 401, { error: "Unauthorized" });
      const definition = await body(req);
      if (!validDefinition(definition)) return json(res, 400, { error: "Invalid room" });
      if (definition.mode === "CPU") definition.difficulty ??= "normal";
      const stale = rooms.get(definition.roomId);
      if (stale?.result && definition.matchId !== stale.matchId) {
        if (!stale.delivered) return json(res, 409, { error: "결과 전송이 완료되지 않았습니다." });
        if (stale instanceof AugmentMarbleRoom || stale instanceof BombBattleRoom) stale.dispose();
        if (stale instanceof AugmentMarbleRoom) stale.forget();
        rooms.delete(definition.roomId); marbleStore.remove(definition.roomId);
      }
      const existing = rooms.get(definition.roomId);
      if (existing && ((Object.keys(existing.definition) as Array<keyof typeof definition>).some(key => key !== "matchId" && JSON.stringify(existing.definition[key]) !== JSON.stringify(definition[key])))) return json(res, 409, { error: "Room conflict" });
      if (!existing && rooms.size >= 200) return json(res, 503, { error: "Room capacity reached" });
      if (existing && definition.matchId && existing.matchId !== definition.matchId) return json(res, 409, { error: "다른 경기가 진행 중입니다." });
      const room = existing ?? (definition.game === "bomb_battle" ? new BombBattleRoom(definition) : definition.game === "rock_run" ? new RockRunRoom(definition) : definition.game === "alkkagi" ? new AlkkagiRoom(definition) : definition.game === "pathblock" ? new PathRoom(definition) : definition.game === "othello" ? new OthelloRoom(definition) : definition.game === "omok" ? new OmokRoom(definition)
        : definition.game === "arrow_dodge" ? new ArrowDodgeRoom(definition) : definition.game === "marble" ? new AugmentMarbleRoom(definition, undefined, marbleStore) : definition.game === "rummikub" ? new RummikubRoom(definition) : new RelayRoom(definition));
      rooms.set(definition.roomId, room);
      if (room instanceof AugmentMarbleRoom) room.persist();
      if (stale && stale !== room) stale.broadcast({ type: "MATCH_REPLACED" });
      return json(res, existing ? 200 : 201, { roomId: definition.roomId, matchId: room.matchId, seed: room.seed, tickRate: 60 });
    }
    if (req.method === "POST" && url.pathname === "/api/oauth/token") {
      if (!clientId || !process.env.DISCORD_CLIENT_SECRET) return json(res, 503, { error: "Discord 앱 설정이 필요합니다." });
      const value = await body(req);
      if (typeof value.code !== "string" || value.code.length > 2048) return json(res, 400, { error: "Invalid OAuth code" });
      if (typeof value.redirect_uri !== "string" || value.redirect_uri.length > 2048) return json(res, 400, { error: "Invalid redirect_uri" });
      const response = await fetch("https://discord.com/api/oauth2/token", {
        method: "POST", body: new URLSearchParams({ client_id: clientId, client_secret: process.env.DISCORD_CLIENT_SECRET, grant_type: "authorization_code", code: value.code, redirect_uri: value.redirect_uri }),
        signal: AbortSignal.timeout(8000),
      });
      const token = await response.json() as any;
      if (!response.ok || !token.access_token) {
        console.error("[activity-server] OAuth token exchange rejected:", response.status, token, "redirect_uri sent:", value.redirect_uri);
        return json(res, 401, { error: "Discord 인증 코드 교환에 실패했습니다." });
      }
      return json(res, 200, { access_token: token.access_token });
    }
    if (req.method === "GET" && url.pathname === "/api/rooms") {
      const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      await identity(token, clientId);
      const guildId = url.searchParams.get("guildId") ?? "";
      await member(token, guildId);
      return json(res, 200, [...rooms.values()].filter(room => room.definition.guildId === guildId).map(room => room.definition));
    }
    if (req.method === "POST" && url.pathname === "/api/rematch") {
      const token = (req.headers.authorization ?? "").replace(/^Bearer /, "");
      const user = await identity(token, clientId);
      const value = await body(req);
      if (typeof value.roomId !== "string") return json(res, 400, { error: "Invalid room" });
      const room = rooms.get(value.roomId);
      if (!room) return json(res, 404, { error: "방이 만료되었습니다. 디스코드 채팅의 [게임 시작] 버튼으로 새로 시작해주세요." });
      if (value.matchId !== room.matchId) return json(res, 409, { error: "경기가 변경되었습니다. 다시 연결해주세요." });
      const multi = room instanceof AugmentMarbleRoom || room instanceof RummikubRoom || room instanceof BombBattleRoom;
      if (!room.result || (!multi && !room.delivered)) return json(res, 409, { error: "경기 결과 전송을 기다려주세요." });
      const { hostId, p2Id, mode } = room.definition;
      const humans = multi ? room.definition.seats!.filter(s => s.userId !== null).map(s => s.userId!) : [hostId, ...(mode === "PVP" && p2Id ? [p2Id] : [])];
      if (!humans.includes(user.id)) return json(res, 403, { error: "참가자만 재대결할 수 있습니다." });
      await member(token, room.definition.guildId);
      if (rooms.get(value.roomId) !== room) return json(res, 409, { error: "경기가 변경되었습니다." });
      if (mode === "PVP") {
        room.rematchVotes.add(user.id);
        if (room instanceof AugmentMarbleRoom) room.persist();
        room.broadcast({ type: "REMATCH_STATUS", ...room.rematchStatus() });
        if (!humans.every(id => room.rematchVotes.has(id)) || !room.delivered)
          return json(res, 202, { waiting: true, votes: room.rematchVotes.size, voters: room.rematchStatus().votes, required: humans.length, waitingForResult: !room.delivered });
      }
      let pending = rematches.get(room.matchId);
      if (!pending) {
        pending = (async () => {
          if (!process.env.BOT_INTERNAL_URL) throw new Error("봇 연결 설정이 필요합니다.");
          const response = await fetch(new URL("/internal/game-rematches", process.env.BOT_INTERNAL_URL), {
            method: "POST", headers: { Authorization: "Bearer " + secret, "content-type": "application/json" },
            body: JSON.stringify({ roomId: value.roomId, matchId: room.matchId, hostId, p2Id, ...(multi ? { seats: room.definition.seats } : {}) }), signal: AbortSignal.timeout(10000),
          });
          const result = await response.json() as any;
          if (!response.ok) throw new Error(result.error ?? "봇 대기방 갱신에 실패했습니다. 다시 시도해주세요.");
          return result;
        })();
        rematches.set(room.matchId, pending);
      }
      try { return json(res, 200, await pending); }
      finally { if (rematches.get(room.matchId) === pending) rematches.delete(room.matchId); }
    }
    json(res, 404, { error: "Not found" });
  } catch (error) {
    console.error("[activity-server]", error);
    if (error instanceof DiscordRateLimitError && !res.headersSent) {
      res.setHeader("Retry-After", String(error.retryAfter));
      return json(res, 429, { error: error.message, retryAfter: error.retryAfter });
    }
    if (!res.headersSent) json(res, 400, { error: error instanceof Error ? error.message : "요청 처리 또는 Discord 인증에 실패했습니다." });
  }
});
server.requestTimeout = 15000;
server.headersTimeout = 10000;
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 8192 });
wss.on("connection", socket => {
  let room: RelayRoom | undefined;
  let peer: Peer | undefined;
  let authenticating = false;
  let alive = true;
  const send = (message: unknown) => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (socket.bufferedAmount > 32 * 1024 * 1024) { socket.close(1008, "Slow connection"); return; }
    socket.send(JSON.stringify(message));
  };
  const timeout = setTimeout(() => { if (!peer) socket.close(1008, "Authentication timeout"); }, 15000);
  const heartbeat = setInterval(() => {
    if (!alive) { socket.terminate(); return; }
    alive = false; socket.ping();
  }, 15000);
  socket.on("pong", () => { alive = true; });
  socket.on("error", () => socket.terminate());
  socket.on("message", async raw => {
    try {
      const message = JSON.parse(raw.toString());
      if (!peer) {
        if (authenticating || message.type !== "AUTH") return;
        authenticating = true;
        const target = rooms.get(message.roomId);
        if (!target) {
          send({ type: "ROOM_CLOSED", message: "방이 닫혔거나 만료되었습니다. 채팅에서 새 방을 만들어주세요." });
          socket.close(1000); return;
        }
        const [user, guildMember] = await Promise.all([
          identity(message.token, clientId),
          member(message.token, target.definition.guildId),
        ]);
        if (socket.readyState !== WebSocket.OPEN) return;
        if (rooms.get(message.roomId) !== target) { send({ type: "MATCH_REPLACED" }); socket.close(1000); return; }
        room = target;
        const guildAvatar = typeof guildMember.avatar === "string" && /^[a-zA-Z0-9_]+$/.test(guildMember.avatar) ? guildMember.avatar : null;
        const candidate: Peer = { id: user.id, name: guildMember.nick || user.name,
          avatarUrl: guildAvatar ? `https://cdn.discordapp.com/guilds/${room.definition.guildId}/users/${user.id}/avatars/${guildAvatar}.png?size=64` : user.avatarUrl, send };
        room.join(candidate); peer = candidate; clearTimeout(timeout);
        return;
      }
      if (message.type === "SHOT" && room instanceof AlkkagiRoom) room.fire(peer, message);
      else if (message.type === "MARBLE_READY" && room instanceof AugmentMarbleRoom) room.setReady(peer, message);
      else if (message.type === "MARBLE_ACTION" && room instanceof AugmentMarbleRoom) room.handle(peer, message);
      else if (message.type === "MARBLE_PRESENTED" && room instanceof AugmentMarbleRoom) room.presentedBy(peer, message);
      else if (message.type === "RUMMI_ACTION" && room instanceof RummikubRoom) room.handle(peer, message);
      else if (message.type === "MOVE" && (room instanceof OmokRoom || room instanceof PathRoom || room instanceof OthelloRoom)) room.move(peer, message);
      else if (message.type === "INPUT") room!.input(peer, message);
      else if (message.type === "RESULT") room!.report(peer, message);
    } catch (error) {
      send({ type: "ERROR", message: error instanceof Error ? error.message : "요청 실패", terminal: !(error instanceof DiscordRateLimitError), retryAfter: error instanceof DiscordRateLimitError ? error.retryAfter : undefined });
      socket.close(1008, "Invalid request");
    }
  });
  socket.on("close", () => {
    clearTimeout(timeout); clearInterval(heartbeat);
    if (peer) room?.leave(peer);
  });
});
const REMATCH_GRACE_MS = 6 * 60_000;
const callbacks = setInterval(() => {
  for (const [roomId, room] of rooms) {
    if (!room.result && Date.now() - room.lastActivity > 5 * 60_000) room.abort("대기 또는 경기 제한 시간이 지났습니다.");
    if (room.result && room.finishedAt && Date.now() - room.finishedAt > REMATCH_GRACE_MS) { room.broadcast({ type: "ROOM_CLOSED", message: "재경기 대기 시간이 만료되었습니다." }); if (room instanceof AugmentMarbleRoom || room instanceof BombBattleRoom) room.dispose(); if (room instanceof AugmentMarbleRoom) room.forget(); rooms.delete(roomId); marbleStore.remove(roomId); continue; }
    room.connectionStatus();
    if (!room.result || room.delivered || room.delivering || !process.env.BOT_INTERNAL_URL) continue;
    room.broadcast({ type: "RESULT_PENDING", result: room.result, message: room instanceof PathRoom || room instanceof AugmentMarbleRoom?"재경기 준비 중...":"경기 결과 저장 중..." });
    room.delivering = true;
    void fetch(new URL("/internal/game-results", process.env.BOT_INTERNAL_URL), {
      method: "POST", headers: { Authorization: "Bearer " + secret, "content-type": "application/json" },
      body: JSON.stringify(room instanceof PathRoom || room instanceof AugmentMarbleRoom?{roomId:room.result.roomId,matchId:room.result.matchId,completed:true}:room.result), signal: AbortSignal.timeout(5000),
    }).then(response => {
      if (!response.ok) return;
      room.delivered = true;
      if (room instanceof AugmentMarbleRoom) room.persist();
      room.broadcast({ type: "FINISHED", result: room.result });
      if (room instanceof BombBattleRoom || room instanceof AugmentMarbleRoom || room instanceof RummikubRoom) room.broadcast({ type: "REMATCH_STATUS", ...room.rematchStatus() });
    }).catch(() => {}).finally(() => { room.delivering = false; });
  }
}, 5000);
server.listen(Number(process.env.PORT ?? 3001), "0.0.0.0", () => console.log("[activity-server] ready"));
export function shutdown() {
  clearInterval(callbacks);
  for (const room of rooms.values()) if (room instanceof OmokRoom || room instanceof PathRoom || room instanceof OthelloRoom || room instanceof AlkkagiRoom || room instanceof AugmentMarbleRoom || room instanceof RummikubRoom || room instanceof BombBattleRoom) room.dispose();
  for (const client of wss.clients) client.terminate();
  wss.close(); server.close();
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
