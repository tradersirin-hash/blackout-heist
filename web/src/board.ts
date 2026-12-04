// The museum drawn on a canvas, and pointer input on its cells.

import { Cell } from '../../game/grid.ts';
import { type Museum, NEVER, POSTS_PER_WING, postCell } from '../../game/museum.ts';

export const WING_COLORS = ['#5ec2b7', '#e0a458', '#b48ade', '#e57a8f'];

export type BoardView = {
  /** Chance a cell is watched, 0..1, or null to hide the shading. */
  risk: Float64Array | null;
  path: readonly number[];
  /** Show the 64 possible guard posts. */
  showPosts: boolean;
  /** Per wing, chance the guard stands on each post (for marker strength). */
  postOdds: number[][] | null;
  hover: number | null;
  /** Posts whose sight to preview (hovering a post marker). */
  previewPost: number | null;
  /** Revealed or curator-known guard posts (0..15 per wing, null if not placed). */
  guards: readonly (number | null)[] | null;
  /** Bit i set: painting i has been stolen already. */
  stolen: number;
  /** Where the thief token is drawn, or null. */
  thief: number | null;
  /** A cell to mark as "seen here". */
  spotted: number | null;
  /** 0..1 red flash. */
  alarm: number;
  /** Curator picking: cells to highlight as choosable. */
  picking: boolean;
  /** Paths of nights already played, with the step a flashlight caught the thief (NEVER if unseen, null if unknown). */
  trails: readonly { path: readonly number[]; spotted: number | null }[];
};

export type BoardEvents = {
  press: (cell: number) => void;
  drag: (cell: number) => void;
  hover: (cell: number | null) => void;
  release: () => void;
};

const PAINT_COLORS = [
  ['#2e5e8c', '#d9a05b'],
  ['#6b3a2e', '#c9b27a'],
  ['#2f4a3a', '#e8d6a0'],
  ['#c59a3d', '#3c6e47'],
  ['#5a3d6b', '#d8c3a5'],
  ['#3f6f8c', '#9cc3cf'],
  ['#7a4b32', '#e2c799'],
  ['#28394f', '#f0e2b6'],
];

export class Board {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private size = 32;
  private view: BoardView | null = null;
  private watch: bigint[];
  private dragging = false;
  private lastDrag = -1;

  constructor(
    private host: HTMLElement,
    private museum: Museum,
    watch: bigint[],
    private events: BoardEvents,
  ) {
    this.watch = watch;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'board-canvas';
    this.canvas.setAttribute('role', 'img');
    this.canvas.setAttribute('aria-label', 'Museum floor plan');
    host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(host);
    this.canvas.addEventListener('pointerdown', (e) => this.onDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onMove(e));
    window.addEventListener('pointerup', () => this.onUp());
    this.canvas.addEventListener('pointerleave', () => this.events.hover(null));
    this.resize();
  }

  get cellSize(): number {
    return this.size;
  }

  set(view: BoardView): void {
    this.view = view;
    this.draw();
  }

  /** Centre of a cell in CSS pixels, relative to the canvas. */
  cellCentre(cell: number): { x: number; y: number } {
    const w = this.museum.grid.width;
    return { x: ((cell % w) + 0.5) * this.size, y: (Math.floor(cell / w) + 0.5) * this.size };
  }

  private resize(): void {
    const { width, height } = this.museum.grid;
    const avail = this.host.clientWidth;
    const maxH = Math.max(240, window.innerHeight - 140);
    this.size = Math.max(18, Math.min(46, Math.floor(Math.min(avail / width, maxH / height))));
    const dpr = window.devicePixelRatio || 1;
    this.canvas.style.width = `${this.size * width}px`;
    this.canvas.style.height = `${this.size * height}px`;
    this.canvas.width = Math.round(this.size * width * dpr);
    this.canvas.height = Math.round(this.size * height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  private cellAt(e: PointerEvent): number | null {
    const r = this.canvas.getBoundingClientRect();
    const x = Math.floor((e.clientX - r.left) / this.size);
    const y = Math.floor((e.clientY - r.top) / this.size);
    const { width, height } = this.museum.grid;
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    return y * width + x;
  }

  private onDown(e: PointerEvent): void {
    const c = this.cellAt(e);
    if (c === null) return;
    this.dragging = true;
    this.lastDrag = c;
    this.canvas.setPointerCapture(e.pointerId);
    this.events.press(c);
  }

  private onMove(e: PointerEvent): void {
    const c = this.cellAt(e);
    this.events.hover(c);
    if (this.dragging && c !== null && c !== this.lastDrag) {
      this.lastDrag = c;
      this.events.drag(c);
    }
  }

  private onUp(): void {
    if (!this.dragging) return;
    this.dragging = false;
    this.events.release();
  }

  draw(): void {
    const v = this.view;
    const ctx = this.ctx;
    const m = this.museum;
    const { width, height, cells } = m.grid;
    const s = this.size;
    ctx.clearRect(0, 0, width * s, height * s);
    if (!v) return;

    // Floor and walls.
    for (let i = 0; i < cells.length; i++) {
      const x = (i % width) * s;
      const y = Math.floor(i / width) * s;
      const t = cells[i];
      if (t === Cell.Wall || t === Cell.Void) {
        ctx.fillStyle = '#1c2130';
        ctx.fillRect(x, y, s, s);
        ctx.fillStyle = '#272e41';
        ctx.fillRect(x, y, s, s * 0.72);
        continue;
      }
      ctx.fillStyle = ((i % width) + Math.floor(i / width)) % 2 ? '#141925' : '#171d2a';
      ctx.fillRect(x, y, s, s);
      if (t === Cell.Glass) {
        ctx.fillStyle = 'rgba(120, 200, 235, 0.16)';
        ctx.fillRect(x + 2, y + 2, s - 4, s - 4);
        ctx.strokeStyle = 'rgba(160, 220, 250, 0.55)';
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 2.5, y + 2.5, s - 5, s - 5);
        ctx.beginPath();
        ctx.moveTo(x + s * 0.3, y + s * 0.75);
        ctx.lineTo(x + s * 0.7, y + s * 0.3);
        ctx.strokeStyle = 'rgba(200, 240, 255, 0.35)';
        ctx.stroke();
      } else if (t === Cell.Statue) {
        ctx.fillStyle = '#2a3042';
        ctx.fillRect(x + s * 0.18, y + s * 0.62, s * 0.64, s * 0.24);
        ctx.beginPath();
        ctx.arc(x + s / 2, y + s * 0.42, s * 0.24, 0, Math.PI * 2);
        ctx.fillStyle = '#5b6378';
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x + s * 0.44, y + s * 0.36, s * 0.08, 0, Math.PI * 2);
        ctx.fillStyle = '#7c8499';
        ctx.fill();
      }
    }

    // Lit cells: revealed guards light what they see.
    if (v.guards) {
      for (let w = 0; w < 4; w++) {
        const k = v.guards[w];
        if (k === null || k === undefined) continue;
        this.lightPost(w * POSTS_PER_WING + k, WING_COLORS[w]!, 0.3);
      }
    }
    if (v.previewPost !== null) this.lightPost(v.previewPost, WING_COLORS[v.previewPost >> 4]!, 0.22);

    // Risk shading.
    if (v.risk) {
      for (let i = 0; i < cells.length; i++) {
        const r = v.risk[i]!;
        if (r <= 0.001) continue;
        const x = (i % width) * s;
        const y = Math.floor(i / width) * s;
        ctx.fillStyle = `rgba(232, 72, 72, ${(0.08 + 0.5 * r).toFixed(3)})`;
        ctx.fillRect(x, y, s, s);
        if (r >= 0.999) {
          ctx.strokeStyle = 'rgba(255, 110, 110, 0.7)';
          ctx.lineWidth = 1;
          ctx.strokeRect(x + 1.5, y + 1.5, s - 3, s - 3);
        }
      }
    }

    // Guard posts.
    if (v.showPosts) {
      for (let p = 0; p < 64; p++) {
        const c = postCell(m, p);
        const odds = v.postOdds ? v.postOdds[p >> 4]![p & 15]! : 1 / 16;
        if (odds <= 0) continue;
        const { x, y } = this.cellCentre(c);
        const r = s * (0.08 + 0.12 * Math.min(1, odds * 4));
        ctx.beginPath();
        ctx.moveTo(x, y - r);
        ctx.lineTo(x + r, y);
        ctx.lineTo(x, y + r);
        ctx.lineTo(x - r, y);
        ctx.closePath();
        ctx.fillStyle = hexAlpha(WING_COLORS[p >> 4]!, v.picking ? 0.85 : 0.35 + 0.5 * Math.min(1, odds * 3));
        ctx.fill();
      }
    }

    // Paintings and the crown.
    m.paintings.forEach((p, i) => {
      const { x, y } = this.cellCentre(p.cell);
      const taken = (v.stolen >> i) & 1;
      if (p.value >= 1000) this.drawCrown(x, y, taken === 1);
      else this.drawPainting(x, y, i, taken === 1);
    });

    // Entrance.
    {
      const { x, y } = this.cellCentre(m.entrance);
      ctx.fillStyle = 'rgba(245, 241, 230, 0.12)';
      ctx.fillRect(x - s / 2, y - s / 2, s, s);
      ctx.fillStyle = '#c8c2b0';
      ctx.font = `600 ${Math.round(s * 0.3)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('IN', x, y);
    }

    // Nights already played: green if unseen, red up to the step a flashlight caught the thief.
    v.trails.forEach((t, n) => {
      if (t.path.length < 2) return;
      const caught = t.spotted !== null && t.spotted !== NEVER;
      const last = caught ? Math.min(t.spotted!, t.path.length - 1) : t.path.length - 1;
      const color = t.spotted === null ? '245, 241, 230' : caught ? '255, 110, 96' : '110, 214, 160';
      const shift = (n - 1) * s * 0.11;
      const at = (c: number) => {
        const p = this.cellCentre(c);
        return { x: p.x + shift, y: p.y + shift };
      };
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      for (let i = 0; i <= last; i++) {
        const { x, y } = at(t.path[i]!);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `rgba(${color}, 0.5)`;
      ctx.lineWidth = Math.max(1.5, s * 0.07);
      ctx.stroke();
      const mark = at(t.path[last]!);
      ctx.beginPath();
      ctx.arc(mark.x, mark.y, s * 0.17, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${color}, 0.9)`;
      ctx.fill();
      ctx.fillStyle = '#11151f';
      ctx.font = `700 ${Math.round(s * 0.22)}px system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(n + 1), mark.x, mark.y + 0.5);
    });

    // The planned path.
    if (v.path.length > 1) {
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      v.path.forEach((c, i) => {
        const { x, y } = this.cellCentre(c);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = 'rgba(245, 241, 230, 0.18)';
      ctx.lineWidth = s * 0.42;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(245, 241, 230, 0.85)';
      ctx.lineWidth = Math.max(1.5, s * 0.07);
      ctx.setLineDash([s * 0.12, s * 0.16]);
      ctx.stroke();
      ctx.setLineDash([]);
      const end = this.cellCentre(v.path[v.path.length - 1]!);
      ctx.beginPath();
      ctx.arc(end.x, end.y, s * 0.13, 0, Math.PI * 2);
      ctx.fillStyle = '#f5f1e6';
      ctx.fill();
    }

    // Seen here.
    if (v.spotted !== null) {
      const { x, y } = this.cellCentre(v.spotted);
      ctx.beginPath();
      ctx.arc(x, y, s * 0.46, 0, Math.PI * 2);
      ctx.strokeStyle = '#ff5a5a';
      ctx.lineWidth = Math.max(2, s * 0.08);
      ctx.stroke();
    }

    // Thief.
    if (v.thief !== null) {
      const { x, y } = this.cellCentre(v.thief);
      ctx.beginPath();
      ctx.arc(x, y, s * 0.3, 0, Math.PI * 2);
      ctx.fillStyle = '#f5f1e6';
      ctx.fill();
      ctx.fillStyle = '#11151f';
      ctx.fillRect(x - s * 0.24, y - s * 0.09, s * 0.48, s * 0.13);
      ctx.fillStyle = '#f5f1e6';
      ctx.fillRect(x - s * 0.14, y - s * 0.06, s * 0.07, s * 0.06);
      ctx.fillRect(x + s * 0.07, y - s * 0.06, s * 0.07, s * 0.06);
    }

    // Hover outline.
    if (v.hover !== null && m.grid.cells[v.hover] === Cell.Floor) {
      const x = (v.hover % width) * s;
      const y = Math.floor(v.hover / width) * s;
      ctx.strokeStyle = 'rgba(245, 241, 230, 0.6)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(x + 1, y + 1, s - 2, s - 2);
    }

    // Darkness at the edges.
    const g = ctx.createRadialGradient(
      (width * s) / 2,
      (height * s) / 2,
      Math.min(width, height) * s * 0.35,
      (width * s) / 2,
      (height * s) / 2,
      Math.max(width, height) * s * 0.75,
    );
    g.addColorStop(0, 'rgba(5, 7, 12, 0)');
    g.addColorStop(1, 'rgba(5, 7, 12, 0.55)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, width * s, height * s);

    if (v.alarm > 0) {
      ctx.fillStyle = `rgba(220, 40, 40, ${(0.35 * v.alarm).toFixed(3)})`;
      ctx.fillRect(0, 0, width * s, height * s);
    }
  }

  private lightPost(post: number, color: string, alpha: number): void {
    const ctx = this.ctx;
    const s = this.size;
    const w = this.museum.grid.width;
    const from = postCell(this.museum, post);
    const fc = this.cellCentre(from);
    for (let c = 0; c < this.watch.length; c++) {
      if (((this.watch[c]! >> BigInt(post)) & 1n) === 0n) continue;
      const x = (c % w) * s;
      const y = Math.floor(c / w) * s;
      const d = Math.hypot(x + s / 2 - fc.x, y + s / 2 - fc.y) / (s * 3.2);
      ctx.fillStyle = hexAlpha(color, alpha * (1 - 0.6 * d) + 0.05);
      ctx.fillRect(x, y, s, s);
    }
    // The guard.
    ctx.beginPath();
    ctx.arc(fc.x, fc.y, s * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.fillStyle = '#11151f';
    ctx.beginPath();
    ctx.arc(fc.x, fc.y - s * 0.05, s * 0.1, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawPainting(x: number, y: number, i: number, taken: boolean): void {
    const ctx = this.ctx;
    const s = this.size;
    const fw = s * 0.62;
    const fh = s * 0.5;
    ctx.fillStyle = taken ? '#3a3a3a' : '#c9a227';
    ctx.fillRect(x - fw / 2, y - fh / 2, fw, fh);
    if (taken) {
      ctx.fillStyle = '#141925';
      ctx.fillRect(x - fw / 2 + 3, y - fh / 2 + 3, fw - 6, fh - 6);
      return;
    }
    const [a, b] = PAINT_COLORS[i % PAINT_COLORS.length]!;
    ctx.fillStyle = a!;
    ctx.fillRect(x - fw / 2 + 3, y - fh / 2 + 3, fw - 6, fh - 6);
    ctx.fillStyle = b!;
    ctx.fillRect(x - fw / 2 + 3, y + fh * 0.05, fw - 6, fh / 2 - 6 > 0 ? fh / 2 - 6 : 1);
    ctx.beginPath();
    ctx.arc(x + fw * 0.15, y - fh * 0.12, s * 0.06, 0, Math.PI * 2);
    ctx.fill();
  }

  private drawCrown(x: number, y: number, taken: boolean): void {
    const ctx = this.ctx;
    const s = this.size;
    if (!taken) {
      const g = ctx.createRadialGradient(x, y, 0, x, y, s * 0.9);
      g.addColorStop(0, 'rgba(242, 201, 76, 0.45)');
      g.addColorStop(1, 'rgba(242, 201, 76, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(x - s, y - s, s * 2, s * 2);
    }
    ctx.beginPath();
    const w = s * 0.62;
    const h = s * 0.42;
    ctx.moveTo(x - w / 2, y + h / 2);
    ctx.lineTo(x - w / 2, y - h / 2);
    ctx.lineTo(x - w / 4, y);
    ctx.lineTo(x, y - h / 2 - s * 0.06);
    ctx.lineTo(x + w / 4, y);
    ctx.lineTo(x + w / 2, y - h / 2);
    ctx.lineTo(x + w / 2, y + h / 2);
    ctx.closePath();
    ctx.fillStyle = taken ? '#3a3a3a' : '#f2c94c';
    ctx.fill();
    if (!taken) {
      ctx.fillStyle = '#c0392b';
      ctx.beginPath();
      ctx.arc(x, y + h * 0.18, s * 0.05, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

export function hexAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

export { NEVER };
