import { bindAudio } from "./music";
import { portrait } from "./bird";
import "../style.css";
import "../augment-marble/style.css";
import "./style.css";
import { authenticate } from "../discord-session";
import { loadSprites } from "../common/sprites";
import {
  fresh,
  play,
  moves,
  legalWall,
  advance,
  limit,
  toss,
  flip,
  anchor,
  row,
} from "../../../shared/pathblock";

document.title = "길막기게임";
const root = document.querySelector<HTMLElement>("#app")!;
const params = new URLSearchParams(location.search);
const online = params.has("room") || params.has("code");
const credentials = online
  ? await authenticate(root, "pathblock").catch((error) => {
      root.textContent = error.message;
      throw error;
    })
  : null;
const levels: Record<string, string> = {
  easy: "쉬움",
  normal: "보통",
  hard: "어려움",
  extreme: "극한",
};
const sprites = loadSprites();
const birds = ["left", "right"].map((side) =>
  sprites[side + "/idle/0"].toDataURL(),
);
const poses = ["#ed625f", "#4386df"].map((c) => ({
  front: portrait(false, c),
  back: portrait(true, c),
}));
const colors = ["레드", "블루"];
root.innerHTML = `<main class="m-shell path">
<header class="heading"><h1>길막기게임</h1><div class="m-header-tools"><span class="m-mode" id="mode"></span><button id="effects"></button><button id="music"></button><button id="help">규칙 보기</button></div></header>
<div class="m-layout"><section class="m-play">
<div class="m-turnbar" id="turnbar"><span class="m-live"></span><strong id="status"></strong><span class="m-turn-number" id="turn"></span><b class="m-clock" id="clock"></b></div>
<div class="stage"><div id="board"><div id="tiles"></div><div id="walls"></div><div id="targets"></div>
${birds.map((url, i) => `<div class="pawn p${i}" id="bird${i}"><img src="${url}"></div>`).join("")}</div>
<div id="veil"><div id="coin"></div><b id="announcement"></b></div></div></section>
<aside class="m-sidebar">
<section class="m-players"><div class="m-section-title"><h2>플레이어</h2><span>남은 벽</span></div>
${[0, 1].map((i) => `<article class="m-player p${i}" style="--seat:var(--team)" id="player${i}"><img src="${birds[i]}"><div><strong><span>${i + 1}P</span> <b id="name${i}"></b></strong><small id="seat${i}"></small></div><b id="left${i}"></b></article>`).join("")}</section>
<section class="m-inspector"><div class="m-section-title"><h2 id="actionTitle">행동 선택</h2></div>
<div id="setup"><label>봇 난이도<select id="level">${Object.entries(levels)
  .map(([v, l]) => `<option value="${v}">${l}</option>`)
  .join(
    "",
  )}</select></label><button class="m-primary" id="start">동전 던지고 시작</button></div>
<div id="actions"><div class="buttons"><button id="move">이동</button><button id="wall">벽 설치</button><button id="rotate">↻ 가로</button></div>
</div><p id="tip" aria-live="polite"></p><button id="showResult" hidden>결과 보기</button></section>
</aside></div></main>
<div class="m-overlay" id="result" hidden><section class="m-result" role="dialog" aria-modal="true" aria-labelledby="outcome">
<img id="winner" width="100" height="80"><span class="m-eyebrow">경기 종료</span><h2 id="outcome"></h2><p id="reason"></p>
${[0, 1].map((i) => `<div><strong id="resultName${i}"></strong><span id="resultSide${i}"></span></div>`).join("")}
<small id="vote" aria-live="polite"></small><button class="m-primary" id="restart">재시작</button><button id="review">게임판 보기</button></section></div>
<dialog><h2>게임 규칙</h2><p>동전으로 선공을 정해요. 내 도도새를 맞은편 끝 줄까지 먼저 보내면 승리해요.</p>
<p>한 턴에 상하좌우 한 칸을 이동하거나 벽 하나를 설치하세요. 상대가 바로 앞에 있으면 뛰어넘어요. 뒤가 막혔다면 상대 옆으로 비켜갈 수 있어요.</p>
<p>벽은 각자 10개예요. 방향을 먼저 정하고 교차점을 누르면 두 칸 길이의 벽이 바로 놓여요. 겹치거나 교차하거나 어느 한쪽의 길을 완전히 막을 수 없어요.</p>
<p>45초 동안 행동하지 않으면 목표까지의 최단 경로로 한 번 이동해요.</p><button id="close">닫기</button></dialog>`;
const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const dialog = document.querySelector("dialog")!;
el("help").onclick = () => dialog.showModal();
el("close").onclick = () => dialog.close();
const level = el("level") as HTMLSelectElement;
level.value = "normal";
let s = fresh(0),
  me = 0,
  ready = !online,
  start = 0,
  deadline = 0,
  offset = 0,
  matchId = "",
  pending = false,
  aborted = false;
let wall = false,
  vertical = false,
  ws: WebSocket | undefined,
  worker: Worker | undefined;
let names = ["나", "도도봇"],
  message = "",
  playing = false;
const now = () => Date.now() + offset;
const view = (a: number) => (me === 1 ? flip(a) : a);
const pct = (n: number) => (n * 100) / 9 + "%";
const onTurn = () =>
  ready &&
  playing &&
  s.winner < 0 &&
  !pending &&
  s.turn === me &&
  !aborted &&
  now() < deadline;
function rect(a: number) {
  const k = anchor(view(a)),
    h = a < 145;
  const x = (k % 8) + 1,
    y = (k >> 3) + 1;
  const width = h ? 1.94 : 0.13,
    height = h ? 0.13 : 1.94;
  return `left:${pct(x - width / 2)};top:${pct(y - height / 2)};width:${pct(width)};height:${pct(height)}`;
}
const { music, move: playMove } = bindAudio(button("music"), button("effects"));
const hopMs = 330;
let reviewing = false,
  voting = false,
  voted = false,
  votes = 0,
  resultTimer = 0;
const shell = document.querySelector<HTMLElement>(".path")!;
function results(done: boolean) {
  if (!done || reviewing) {
    clearTimeout(resultTimer);
    resultTimer = 0;
    el("result").hidden = true;
    shell.inert = false;
    return;
  }
  const w = s.winner;
  el("winner").hidden = aborted;
  if (!aborted) (el("winner") as HTMLImageElement).src = poses[w].front;
  el("outcome").textContent = aborted
    ? "경기 중단"
    : me < 0
      ? names[w] + " 승리"
      : w === me
        ? "승리!"
        : "패배";
  el("reason").textContent = aborted
    ? "경기가 중단되었습니다."
    : colors[w] + " 도도새가 맞은편 끝 줄에 먼저 도착했습니다.";
  for (const i of [0, 1]) {
    el("resultName" + i).textContent = i + 1 + "P " + names[i];
    el("resultSide" + i).textContent = aborted
      ? "—"
      : i === w
        ? "승리"
        : "패배";
  }
  el("vote").textContent =
    message ||
    (me < 0
      ? "관전 중"
      : voting
        ? "재시작 요청 중…"
        : voted
          ? "상대의 동의를 기다리고 있어요."
          : votes
            ? "상대가 재시작을 요청했어요."
            : "");
  button("restart").hidden = me < 0;
  button("restart").disabled = voting || voted;
  if (!resultTimer && el("result").hidden)
    resultTimer = window.setTimeout(() => {
      dialog.close();
      shell.inert = true;
      el("result").hidden = false;
      el(me < 0 ? "review" : "restart").focus();
    }, 380);
}
el("review").onclick = () => {
  reviewing = true;
  draw();
};
el("showResult").onclick = () => {
  reviewing = false;
  draw();
};
el("restart").onclick = async () => {
  if (me < 0 || voting || voted) return;
  if (!credentials) {
    el("start").click();
    return;
  }
  voting = true;
  message = "";
  results(true);
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await fetch("/api/rematch", {
        method: "POST",
        headers: {
          Authorization: "Bearer " + credentials.token,
          "content-type": "application/json",
        },
        body: JSON.stringify({ roomId: credentials.roomId, matchId }),
      });
      const data = await res.json();
      if (
        res.status === 409 &&
        data.error?.includes("결과 전송") &&
        attempt < 4
      ) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        continue;
      }
      if (!res.ok) throw Error(data.error || "재시작 요청 실패");
      if (data.waiting) voted = true;
      else location.reload();
      break;
    }
  } catch (error) {
    message = (error as Error).message;
  } finally {
    voting = false;
    results(true);
  }
};
const previous = [-1, -1];
if (online) el("board").hidden = true;
function draw() {
  const active = onTurn(),
    tossing = start > now() && ready;
  const done = s.winner >= 0 || aborted;
  results(done);
  el("showResult").hidden = !done;
  el("mode").textContent =
    me < 0 ? "온라인 · 관전" : online ? "온라인 대전" : "도도봇과 연습";
  el("turnbar").style.setProperty("--seat", s.turn ? "#4386df" : "#ed625f");
  el("turn").textContent = start ? s.ply + (done ? 0 : 1) + "턴" : "";
  el("actionTitle").textContent = done
    ? "경기 종료"
    : !start
      ? "경기 준비"
      : me < 0
        ? "관전 중"
        : "행동 선택";
  music(!!start && ready && !done);
  el("setup").hidden = online || (!!start && !done);
  el("actions").hidden = !el("setup").hidden || me < 0 || done;
  el("status").textContent = aborted
    ? "경기 중단"
    : done
      ? colors[s.winner] + " 승리"
      : !ready
        ? "접속 대기 중"
        : !start
          ? "AI 대전"
          : tossing
            ? "선공 결정 중"
            : me < 0
              ? "관전 · " + colors[s.turn] + " 차례"
              : s.turn === me
                ? "내 차례"
                : "상대 차례";
  el("veil").hidden = !tossing;
  el("coin").hidden = !tossing;
  el("coin").className = "p" + s.turn;
  el("coin").style.backgroundImage = "url(" + birds[s.turn] + ")";
  el("announcement").textContent = tossing
    ? colors[s.turn] + " 선공"
    : aborted
      ? "경기 중단"
      : colors[s.winner] + " 승리!";
  el("tiles").innerHTML = Array.from(
    { length: 81 },
    (_, a) =>
      `<div class="tile ${row(view(a)) === 0 ? "p1" : row(view(a)) === 8 ? "p0" : ""}">${row(a) === 0 ? "⌃" : row(a) === 8 ? "⌄" : ""}</div>`,
  ).join("");
  for (const i of [0, 1]) {
    el("player" + i).classList.toggle(
      "active",
      !!start && s.turn === i && !done,
    );
    el("seat" + i).textContent = colors[i] + (i === me ? " · 나" : "");
    el("name" + i).textContent = names[i];
    el("left" + i).textContent = s.left[i] + "개";
    const p = view(s.pos[i]),
      bird = el("bird" + i);
    const from = view(s.origin?.[i] ?? s.pos[i]);
    const dy =
      from === p ? (view(i ? 4 : 76) === 76 ? -1 : 1) : row(p) - row(from);
    const facing =
      dy < 0 ? "back" : dy > 0 ? "front" : p < from ? "left" : "right";
    const img = bird.querySelector("img")!;
    img.src = dy ? poses[i][dy < 0 ? "back" : "front"] : birds[i];
    img.style.scale = facing === "left" ? "-1 1" : "1";
    bird.dataset.facing = facing;
    if (previous[i] >= 0 && previous[i] !== p && s.ply > 0) {
      const jump =
        Math.abs(row(previous[i]) - row(p)) +
          Math.abs((previous[i] % 9) - (p % 9)) >
        1;
      playMove(jump, hopMs);
      bird.animate(
        [
          { translate: "0 0" },
          { translate: jump ? "0 -85%" : "0 -32%" },
          { translate: "0 0" },
        ],
        { duration: hopMs, easing: "ease-in-out" },
      );
    }
    previous[i] = p;
    bird.style.left = pct((p % 9) + 0.5);
    bird.style.top = pct(row(p) + 0.55);
  }

  const wallLayer = el("walls");
  const existing = wallLayer.querySelectorAll(".placed");
  if (existing.length > s.walls.length) wallLayer.replaceChildren();
  wallLayer.querySelector(".preview")?.remove();
  wallLayer.insertAdjacentHTML(
    "beforeend",
    s.walls
      .map((a, i) =>
        i < existing.length
          ? ""
          : `<i class="bar placed p${s.owners[i]}" style="${rect(a)}"></i>`,
      )
      .join(""),
  );
  el("targets").innerHTML = !active
    ? ""
    : (wall
        ? Array.from({ length: 64 }, (_, k) => view((vertical ? 145 : 81) + k))
        : moves(s)
      )
        .map((a) => {
          const k = wall ? anchor(view(a)) : view(a);
          const x = wall ? (k % 8) + 1 : (k % 9) + 0.5,
            y = wall ? (k >> 3) + 1 : row(k) + 0.5;
          return `<button aria-label="${wall ? "벽" : "이동"} ${x}, ${y}" data-at="${a}" style="left:${pct(x)};top:${pct(y)}" class="target p${s.turn} ${wall ? (vertical ? "joint vertical" : "joint") : ""}"></button>`;
        })
        .join("");
  button("move").disabled = !active;
  button("wall").disabled = !active || !s.left[s.turn];
  button("rotate").hidden = !wall;
  button("rotate").disabled = !active;
  el("rotate").textContent = vertical ? "↻ 세로" : "↻ 가로";
  el("move").classList.toggle("selected", !wall);
  el("wall").classList.toggle("selected", wall);
  el("tip").textContent =
    message ||
    (done
      ? online
        ? "결과 화면에서 재시작할 수 있어요."
        : "다시 도전할 난이도를 선택하세요."
      : !start
        ? "맞은편 끝 줄에 먼저 도착하세요."
        : !active
          ? "맞은편 끝 줄에 먼저 도착하세요."
          : wall
            ? "방향을 정한 뒤 교차점을 누르면 바로 설치돼요."
            : "표시된 칸을 누르면 바로 이동해요.");
}
function reset() {
  wall = vertical = pending = false;

  message = "";
}
const targets = el("targets");
function hoverWall(e: Event) {
  if (!wall || !onTurn()) return;
  const a = Number((e.target as HTMLElement).dataset.at);
  el("walls").querySelector(".preview")?.remove();
  if (Number.isInteger(a))
    el("walls").insertAdjacentHTML(
      "beforeend",
      `<i class="bar preview ${legalWall(s, a) ? "good" : "bad"}" style="${rect(a)}"></i>`,
    );
}
targets.onpointerover = hoverWall;
targets.addEventListener("focusin", hoverWall);
function hideHover() {
  el("walls").querySelector(".preview")?.remove();
}
targets.onpointerout = hideHover;
targets.addEventListener("focusout", hideHover);
el("targets").onclick = (e) => {
  const at = Number((e.target as HTMLElement).dataset.at);
  if (!onTurn() || !Number.isInteger(at)) return;
  if (wall && !legalWall(s, at)) {
    el("tip").textContent = "벽이 겹치거나 길이 모두 막혀요.";
    return;
  }
  if (!online) return local(at);
  ws?.send(JSON.stringify({ type: "MOVE", matchId, revision: s.ply, at }));
  pending = true;
  draw();
};
for (const id of ["move", "wall"])
  el(id).onclick = () => {
    message = "";
    wall = id === "wall";
    draw();
  };
el("rotate").onclick = () => {
  vertical = !vertical;

  draw();
};
function local(a: number) {
  s = play(s, a);
  reset();
  deadline = now() + limit;
  draw();
  bot();
}
function bot() {
  if (online || s.winner >= 0 || !s.turn || worker) return;
  const before = s,
    earliest = now() + 650;
  const cpu = (worker = new Worker(new URL("./worker.ts", import.meta.url), {
    type: "module",
  }));
  const finish = (a: number) =>
    setTimeout(
      () => {
        if (before !== s || cpu !== worker) return;
        cpu.terminate();
        worker = undefined;
        local(a);
      },
      Math.max(0, earliest - now()),
    );
  cpu.onmessage = (e) => finish(e.data);
  cpu.onerror = () => finish(advance(s));
  cpu.postMessage({ state: s, level: level.value });
}
el("start").onclick = () => {
  reviewing = false;
  reset();
  s = fresh(crypto.getRandomValues(new Uint8Array(1))[0] % 2);
  playing = false;
  names[1] = "도도봇 · " + levels[level.value];
  start = now() + toss;
  deadline = start + limit;
  draw();
};
setInterval(() => {
  if (!ready || !start || s.winner >= 0 || aborted) {
    el("clock").textContent = "";
    return;
  }
  if (!playing && now() >= start) {
    playing = true;
    draw();
    bot();
  }
  const remaining = Math.min(limit, Math.max(0, deadline - now()));
  el("clock").textContent = Math.ceil(remaining / 1000) + "초";

  if (!online && !remaining) {
    worker?.terminate();
    worker = undefined;
    local(advance(s));
  }
}, 80);
draw();
if (credentials) {
  ws = new WebSocket(
    (location.protocol === "https:" ? "wss://" : "ws://") +
      location.host +
      "/ws",
  );
  ws.onopen = () => ws!.send(JSON.stringify({ type: "AUTH", ...credentials }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "MATCH_REPLACED") {
      location.reload();
      return;
    }
    if (m.type === "REMATCH_STATUS" && m.matchId === matchId) {
      votes = m.votes.length;
      if (!reviewing) results(true);
      return;
    }
    if (m.type === "PATH_JOIN")
      me = m.role === "right" ? 1 : m.role === "left" ? 0 : -1;
    else if (m.type === "PATH_STATE") {
      if (m.matchId !== matchId || m.state.ply !== s.ply) reset();
      if (m.matchId !== matchId || m.state.ply > s.ply + 1) previous.fill(-1);
      s = m.state;
      el("board").hidden = false;
      matchId = m.matchId;
      offset = m.now - Date.now();
      ready = m.ready;
      start = m.start;
      deadline = m.deadline;
      names = m.names;
      if (m.level) names[1] += " · " + levels[m.level];
      playing = !!start && now() >= start;
      aborted = m.aborted;
    } else if (["ERROR", "ROOM_CLOSED", "MOVE_REJECTED"].includes(m.type)) {
      message = m.message;
      pending = false;
    } else return;
    draw();
  };
  ws.onclose = () => {
    ready = false;
    message ||= "연결이 끊겼어요. 새로고침해 주세요.";
    draw();
  };
}
