// Same 40 × 32 frame and palette as the side profile.
export function portrait(back: boolean, scarf: string) {
  const c = document.createElement("canvas");
  c.width = 40;
  c.height = 32;
  const ctx = c.getContext("2d")!;
  const ink = "#303b36",
    cream = "#f2eddb",
    grey = "#829084",
    light = "#b5bcaa";
  function box(color: string, x: number, y: number, w: number, h: number) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  }
  for (const x of [13, 22]) {
    box(ink, x + 1, 26, 3, 5);
    box(ink, x, 30, 6, 2);
  }
  box(ink, 10, 14, 20, 14);
  box(ink, 7, 17, 26, 8);
  box(grey, 12, 15, 16, 11);
  box(grey, 9, 18, 22, 5);
  box(back ? grey : light, 14, 19, 12, 7);
  for (const x of [10, 27]) box("#657367", x, 19, 3, 5);
  box(ink, 17, 1, 3, 5);
  box(ink, 20, 2, 3, 3);
  box(ink, 12, 4, 16, 14);
  box(ink, 10, 7, 20, 8);
  box(cream, 14, 6, 12, 10);
  box(cream, 12, 8, 16, 6);
  box(scarf, 12, 16, 16, 3);
  if (back) {
    box("#d5cfb6", 14, 14, 12, 2);
    box(scarf, 16, 18, 4, 4);
    box(scarf, 13, 20, 4, 3);
    box(ink, 17, 23, 6, 4);
    box(ink, 15, 21, 4, 4);
    box(ink, 21, 21, 4, 4);
    box(light, 18, 22, 4, 3);
  } else {
    for (const x of [14, 24]) box(ink, x, 9, 2, 3);
    box(ink, 15, 12, 10, 6);
    box(ink, 18, 17, 5, 3);
    box("#d8af65", 16, 13, 8, 3);
    box("#ffdb87", 17, 13, 6, 1);
    box("#d8af65", 19, 16, 3, 2);
  }
  return c.toDataURL();
}
