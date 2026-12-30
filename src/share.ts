// The picture people share: a glowing planet, one big result and an invitation. It never names or
// shows a place, so sharing a result doesn't give away where the player is.
import { DEG, toVec, type Vec } from "./geo.ts";
import { heatColor, landDots } from "./globe.ts";
import type { LandMask } from "./land.ts";

const WIDTH = 1080;
const HEIGHT = 1350;
const LEFT = 84;
const TEXT_WIDTH = WIDTH - 2 * LEFT;
const PLANET = { x: WIDTH / 2, y: 1500, radius: 830 };
/** Always the same view, whoever shares it. */
const VIEW = { lat: 4, lon: 12 };
export const LINK = "https://warmer.melcomsmit.com/";

export interface Card {
  lead: string;
  big: string;
  sub: string;
  /** 0 is cold, 1 is hot. Sets the colour of the whole card. */
  heat: number;
  /** One warmth per mystery guess. */
  guesses?: number[];
  /** Guesses allowed, so that unused ones show as empty. */
  allowed?: number;
  ask: string;
}

const display = (weight: number, size: number) => `${weight} ${size}px Unbounded, system-ui, sans-serif`;
const plain = (size: number) => `400 ${size}px system-ui, sans-serif`;

/** The name with its drawn W, as in the page's heading. `em` is the text size. */
function drawName(ctx: CanvasRenderingContext2D, x: number, baseline: number, em: number): void {
  const scale = (1.18 * em) / 96;
  ctx.save();
  ctx.translate(x, baseline - 0.885 * em + 0.02 * em);
  ctx.scale(scale, scale);
  const line = ctx.createLinearGradient(8, 0, 78, 0);
  line.addColorStop(0, "#6fb4ff");
  line.addColorStop(0.5, "#f3d19a");
  line.addColorStop(1, "#ff8a4c");
  ctx.strokeStyle = line;
  ctx.lineWidth = 17;
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.stroke(new Path2D("M10 20 L28 62 L44 28 L60 62 L77 20"));
  const glow = ctx.createRadialGradient(78, 17, 0, 78, 17, 24);
  glow.addColorStop(0, "rgba(255, 178, 127, 1)");
  glow.addColorStop(0.35, "rgba(255, 138, 76, 0.75)");
  glow.addColorStop(1, "rgba(255, 138, 76, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(54, -7, 48, 48);
  ctx.fillStyle = "#fff3e6";
  ctx.beginPath();
  ctx.arc(78, 17, 9, 0, 2 * Math.PI);
  ctx.fill();
  ctx.restore();
  ctx.font = display(800, em);
  ctx.fillStyle = "#e2e6ee";
  ctx.fillText("armer", x + 1.13 * em, baseline);
}

/** The largest size, up to `max`, at which the text fits the card. */
function fit(ctx: CanvasRenderingContext2D, text: string, weight: number, max: number): number {
  ctx.font = display(weight, max);
  return Math.floor(Math.min(max, (max * TEXT_WIDTH) / ctx.measureText(text).width));
}

function drawPlanet(ctx: CanvasRenderingContext2D, land: LandMask | null, color: string) {
  const { x, y, radius } = PLANET;
  const glow = ctx.createRadialGradient(x, y, radius * 0.97, x, y, radius * 1.5);
  glow.addColorStop(0, `rgba(${color}, 0.75)`);
  glow.addColorStop(0.12, `rgba(${color}, 0.34)`);
  glow.addColorStop(0.45, `rgba(${color}, 0.1)`);
  glow.addColorStop(1, `rgba(${color}, 0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  const sea = ctx.createRadialGradient(x - radius * 0.2, y - radius * 0.75, 0, x, y, radius * 1.1);
  sea.addColorStop(0, "#1d2a3f");
  sea.addColorStop(1, "#090d14");
  ctx.fillStyle = sea;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.fill();

  if (land) {
    const forward = toVec(VIEW);
    const right: Vec = [-Math.sin(VIEW.lon * DEG), Math.cos(VIEW.lon * DEG), 0];
    const up: Vec = [
      -Math.sin(VIEW.lat * DEG) * Math.cos(VIEW.lon * DEG),
      -Math.sin(VIEW.lat * DEG) * Math.sin(VIEW.lon * DEG),
      Math.cos(VIEW.lat * DEG),
    ];
    const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    for (const v of landDots(land)) {
      const depth = dot(v, forward);
      if (depth <= 0.03) continue;
      // Land catches the glow near the rim and fades to blue-grey towards the middle.
      ctx.fillStyle = depth < 0.55 ? `rgba(${color}, ${0.85 - depth})` : "rgba(110, 135, 170, 0.42)";
      ctx.beginPath();
      ctx.arc(x + dot(v, right) * radius, y - dot(v, up) * radius, 1.2 + 1.7 * depth, 0, 2 * Math.PI);
      ctx.fill();
    }
  }
  ctx.strokeStyle = `rgba(${color}, 0.95)`;
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, 2 * Math.PI);
  ctx.stroke();

  const shade = ctx.createLinearGradient(0, 960, 0, HEIGHT);
  shade.addColorStop(0, "rgba(7, 9, 13, 0)");
  shade.addColorStop(0.55, "rgba(7, 9, 13, 0.82)");
  shade.addColorStop(1, "rgba(7, 9, 13, 0.95)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 960, WIDTH, HEIGHT - 960);
}

export async function drawCard(canvas: HTMLCanvasElement, card: Card, land: LandMask | null): Promise<void> {
  await Promise.allSettled([document.fonts.load(display(800, 100)), document.fonts.load(display(500, 40))]);
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d")!;
  const color = heatColor(card.heat);
  ctx.fillStyle = "#07090d";
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  for (let i = 0; i < 230; i++) {
    ctx.fillStyle = `rgba(223, 232, 247, ${0.1 + Math.random() * 0.5})`;
    const size = 1 + Math.random() * 2;
    ctx.fillRect(Math.random() * WIDTH, Math.random() * 900, size, size);
  }
  drawPlanet(ctx, land, color);

  ctx.textBaseline = "alphabetic";
  drawName(ctx, LEFT, 136, 58);

  ctx.fillStyle = "#e2e6ee";
  ctx.font = display(500, fit(ctx, card.lead, 500, 44));
  ctx.fillText(card.lead, LEFT, 286);

  const size = fit(ctx, card.big, 800, 176);
  ctx.font = display(800, size);
  ctx.shadowColor = `rgba(${color}, 0.55)`;
  ctx.shadowBlur = 60;
  ctx.fillStyle = `rgb(${color})`;
  ctx.fillText(card.big, LEFT - size * 0.04, 306 + size);
  ctx.shadowBlur = 0;

  let y = 306 + size + 76;
  if (card.guesses) {
    const count = card.allowed ?? card.guesses.length;
    for (let i = 0; i < count; i++) {
      const guess = card.guesses[i];
      const x = LEFT + 34 + i * 92;
      ctx.beginPath();
      ctx.arc(x, y + 12, 32, 0, 2 * Math.PI);
      if (guess === undefined) {
        ctx.strokeStyle = "rgba(152, 161, 178, 0.4)";
        ctx.lineWidth = 3;
        ctx.stroke();
      } else {
        ctx.shadowColor = `rgba(${heatColor(guess)}, 0.8)`;
        ctx.shadowBlur = 10 + 30 * guess;
        ctx.fillStyle = `rgb(${heatColor(guess)})`;
        ctx.fill();
        ctx.shadowBlur = 0;
      }
    }
    y += 112;
  }
  ctx.fillStyle = "#b3bccb";
  ctx.font = plain(36);
  ctx.fillText(card.sub, LEFT, y);

  ctx.fillStyle = "#ffffff";
  ctx.font = display(700, fit(ctx, card.ask, 700, 58));
  ctx.fillText(card.ask, LEFT, 1214);
  ctx.fillStyle = `rgb(${color})`;
  ctx.font = display(500, 32);
  ctx.fillText("warmer.melcomsmit.com", LEFT, 1276);
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Shows the card with ways to send it. The picture is made ready first, so the share sheet opens at once. */
export async function openShare(card: Card, text: string, land: LandMask | null): Promise<void> {
  const box = $<HTMLDialogElement>("share-box");
  const canvas = $<HTMLCanvasElement>("share-card");
  const send = $<HTMLButtonElement>("share-send");
  const save = $<HTMLButtonElement>("share-save");
  const copy = $<HTMLButtonElement>("share-copy");
  const note = $("share-note");
  note.textContent = "";
  send.hidden = true;
  save.disabled = true;
  canvas.setAttribute("aria-label", text);
  await drawCard(canvas, card, land);
  box.showModal();
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/png"));
  const file = blob && new File([blob], "warmer.png", { type: "image/png" });
  save.disabled = !file;
  send.hidden = !(file && navigator.canShare?.({ files: [file] }));
  send.onclick = () => {
    navigator.share({ files: [file!], text }).catch((error: Error) => {
      if (error.name !== "AbortError") note.textContent = "Sharing didn't work here. Save the picture instead.";
    });
  };
  save.onclick = () => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file!);
    link.download = "warmer.png";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
  };
  copy.onclick = () => {
    navigator.clipboard.writeText(text).then(
      () => (note.textContent = "Copied."),
      () => (note.textContent = "Your browser didn't allow copying."),
    );
  };
}
