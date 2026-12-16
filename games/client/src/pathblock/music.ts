// Eight bars of plucked melody, soft chords and bass at 100 BPM.
export function bindAudio(
  button: HTMLButtonElement,
  effects: HTMLButtonElement,
) {
  let ctx: AudioContext | undefined, output: GainNode | undefined;
  let enabled = true,
    playing = false,
    next = 0,
    step = 0;
  const key = "pathblock-music";
  try {
    enabled = localStorage.getItem(key) !== "off";
  } catch {}
  let audible = true;
  const fxKey = "pathblock-effects";
  try {
    audible = localStorage.getItem(fxKey) !== "off";
  } catch {}
  function move(jump: boolean, durationMs: number) {
    if (!audible || document.hidden || ctx?.state !== "running") return;
    const audio = ctx,
      now = audio.currentTime;
    function hit(
      at: number,
      start: number,
      end: number,
      length: number,
      level: number,
    ) {
      const osc = audio.createOscillator(),
        gain = audio.createGain();
      osc.frequency.setValueAtTime(start, at);
      osc.frequency.exponentialRampToValueAtTime(end, at + length * 0.65);
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(level, at + 0.003);
      gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
      osc.connect(gain).connect(audio.destination);
      osc.start(at);
      osc.stop(at + length);
    }
    // A light lift followed by a wooden tap at the end of the hop.
    hit(now, 330, jump ? 920 : 510, jump ? 0.21 : 0.085, jump ? 0.095 : 0.06);
    const land = now + durationMs / 1000 - 0.012;
    hit(land, 440, jump ? 134 : 185, 0.145, jump ? 0.23 : 0.18);
    hit(land, 1130, 760, 0.052, 0.09);
    if (jump) hit(land + 0.056, 310, 160, 0.09, 0.07);
  }
  const chords = [
    [48, 60, 64, 67],
    [43, 59, 62, 69],
    [45, 60, 64, 67],
    [41, 57, 60, 64],
    [50, 62, 65, 69],
    [43, 59, 62, 65],
    [48, 60, 64, 69],
    [43, 59, 62, 67],
  ];
  const melody = [
    [76, 0, 79, 81, 0, 79, 76, 0],
    [74, 0, 71, 0, 74, 76, 0, 0],
    [72, 0, 76, 79, 0, 76, 72, 0],
    [69, 0, 72, 0, 76, 0, 0, 0],
    [77, 0, 76, 74, 0, 72, 69, 0],
    [71, 74, 0, 79, 0, 77, 74, 0],
    [76, 0, 72, 0, 69, 72, 76, 0],
    [74, 0, 71, 0, 67, 0, 0, 0],
  ];
  function schedule() {
    if (!ctx || !output || ctx.state !== "running") return;
    const audio = ctx,
      bus = output;
    next = Math.max(next, audio.currentTime + 0.015);
    while (next < audio.currentTime + 0.16) {
      const note = (
        pitch: number,
        volume: number,
        duration: number,
        type: OscillatorType = "sine",
      ) => {
        if (!pitch) return;
        const osc = audio.createOscillator(),
          gain = audio.createGain();
        osc.frequency.value = 440 * 2 ** ((pitch - 69) / 12);
        osc.type = type;
        gain.gain.setValueAtTime(0, next);
        gain.gain.linearRampToValueAtTime(volume, next + 0.014);
        gain.gain.exponentialRampToValueAtTime(0.0001, next + duration);
        osc.connect(gain).connect(bus);
        osc.start(next);
        osc.stop(next + duration);
      };
      const bar = step >> 3,
        beat = step % 8,
        chord = chords[bar];
      if (beat % 4 === 0) note(chord[0], 0.065, 1.1);
      if (beat === 2 || beat === 6)
        chord.slice(1).forEach((n) => note(n, 0.017, 0.72));
      note(melody[bar][beat], 0.032, 0.76, "triangle");
      next += 0.3;
      step = (step + 1) % 64;
    }
  }
  function sync() {
    const active = enabled && playing && !document.hidden;
    if (!active && output && ctx) {
      const old = output;
      output = undefined;
      old.gain.setTargetAtTime(0, ctx.currentTime, 0.02);
      setTimeout(() => old.disconnect(), 150);
    }
    if (active && ctx && !output) {
      output = ctx.createGain();
      output.gain.value = 0.6;
      output.connect(ctx.destination);
      next = ctx.currentTime;
      schedule();
    }
    effects.textContent = audible ? "효과음 켜짐" : "효과음 꺼짐";
    effects.setAttribute("aria-pressed", String(audible));
    button.textContent = enabled ? "♫ 브금 켜짐" : "♫ 브금 꺼짐";
    button.setAttribute("aria-pressed", String(enabled));
  }
  function unlock() {
    if (!enabled && !audible) return;
    try {
      ctx ??= new AudioContext();
      if (ctx.state === "suspended") void ctx.resume().catch(() => {});
      sync();
    } catch {}
  }
  effects.onclick = () => {
    audible = !audible;
    try {
      localStorage.setItem(fxKey, audible ? "on" : "off");
    } catch {}
    unlock();
    sync();
  };
  button.onclick = () => {
    enabled = !enabled;
    try {
      localStorage.setItem(key, enabled ? "on" : "off");
    } catch {}
    unlock();
    sync();
  };
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
  document.addEventListener("visibilitychange", sync);
  setInterval(schedule, 75);
  sync();
  return {
    move,
    music(active: boolean) {
      playing = active;
      sync();
    },
  };
}
