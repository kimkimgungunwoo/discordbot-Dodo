import { randomInt } from "node:crypto";
import { Worker } from "node:worker_threads";
import { AiQueue } from "./ai-queue.js";
import { RelayRoom } from "./volleyball-room.js";
import type { Peer } from "./protocol.js";
import {
  choose,
  fresh,
  play,
  advance,
  limit,
  toss,
} from "../../shared/pathblock.js";

const cpuQueue = new AiQueue<number>(2, 12000);
export class PathRoom extends RelayRoom {
  state = fresh(randomInt(2));
  start = 0;
  deadline = 0;
  private names = ["레드", "도도봇"];
  private timer?: ReturnType<typeof setTimeout>;
  private controller?: AbortController;
  join(peer: Peer) {
    if ([...this.peers].some((p) => p.id === peer.id))
      throw Error("이미 접속 중입니다.");
    const role = this.role(peer.id);
    if (role === "spectator" && this.spectators().length >= 50)
      throw Error("관전 인원이 가득 찼습니다.");
    this.peers.add(peer);
    if (role !== "spectator") this.names[role === "left" ? 0 : 1] = peer.name;
    peer.send({ type: "PATH_JOIN", role });
    if (this.ready() && !this.result && !this.timer) {
      if (!this.start) this.start = Date.now() + toss;
      this.schedule();
    }
    this.presence();
  }
  leave(peer: Peer) {
    this.peers.delete(peer);
    if (!this.ready()) this.dispose();
    this.presence();
  }
  connectionStatus() {}
  presence() {
    this.broadcast({
      type: "PATH_STATE",
      matchId: this.matchId,
      now: Date.now(),
      ready: this.ready(),
      state: this.state,
      start: this.start,
      deadline: this.deadline,
      names: this.names,
      aborted: this.result?.aborted,
      level: this.definition.mode === "CPU" ? this.definition.difficulty : null,
    });
  }
  move(peer: Peer, m: any) {
    if (
      this.result ||
      !this.ready() ||
      !this.start ||
      Date.now() < this.start ||
      Date.now() >= this.deadline ||
      m.matchId !== this.matchId ||
      m.revision !== this.state.ply ||
      this.role(peer.id) !== (this.state.turn ? "right" : "left")
    )
      return peer.send({
        type: "MOVE_REJECTED",
        message: "지금은 선택할 수 없습니다.",
      });
    try {
      this.commit(m.at);
    } catch {
      peer.send({
        type: "MOVE_REJECTED",
        message: "이 위치는 사용할 수 없습니다.",
      });
    }
  }
  private commit(a: number) {
    this.state = play(this.state, a);
    this.lastActivity = Date.now();
    this.dispose();
    if (this.state.winner >= 0) {
      this.finishedAt = Date.now();
      this.result = {
        roomId: this.definition.roomId,
        matchId: this.matchId,
        winnerId: null,
      };
    } else this.schedule();
    this.presence();
  }
  private schedule() {
    const wait = Math.max(0, this.start - Date.now());
    this.deadline = Date.now() + wait + limit;
    const auto = () => this.commit(advance(this.state));
    if (this.definition.mode !== "CPU" || !this.state.turn) {
      this.timer = setTimeout(auto, wait + limit);
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = setTimeout(auto, 15000);
      const level = this.definition.difficulty ?? "normal";
      if (level === "easy" || level === "normal") {
        this.commit(choose(this.state, level));
        return;
      }
      const controller = (this.controller = new AbortController());
      const state = this.state;
      void cpuQueue
        .run(
          (remaining, signal) =>
            new Promise<number>((resolve, reject) => {
              const worker = new Worker(
                new URL("./pathblock-worker.ts", import.meta.url),
                { workerData: { state, level } },
              );
              const stop = () => void worker.terminate();
              const timeout = setTimeout(stop, remaining);
              signal.addEventListener("abort", stop, { once: true });
              let choice: number | undefined;
              worker.once("message", (a) => {
                choice = a;
              });
              worker.once("error", (err) => console.error("Path AI", err));
              worker.once("exit", () => {
                clearTimeout(timeout);
                signal.removeEventListener("abort", stop);
                if (choice === undefined) reject(Error("AI 중단"));
                else resolve(choice);
              });
            }),
          controller.signal,
        )
        .then((a) => {
          if (!controller.signal.aborted) this.commit(a);
        })
        .catch(() => {
          if (!controller.signal.aborted) auto();
        });
    }, wait + 650);
  }
  input() {}
  report() {}
  abort(reason: string) {
    this.dispose();
    super.abort(reason);
    this.presence();
  }
  dispose() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.controller?.abort();
    this.controller = undefined;
    this.deadline = 0;
  }
}
