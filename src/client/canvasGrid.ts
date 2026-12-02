import type { CellPatch, GridCell } from "../shared/protocol.ts";

export class CanvasGridRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private cols = 0;
  private rows = 0;
  private cellW = 14;
  private cellH = 22;
  private fontSize = 18;
  private offsetX = 0;
  private offsetY = 0;
  private cells: GridCell[] = [];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("2D canvas context unavailable");
    this.ctx = ctx;
  }

  getDimensions(): { cols: number; rows: number } {
    return { cols: this.cols, rows: this.rows };
  }

  resizeToContainer(widthPx: number, heightPx: number): { cols: number; rows: number } {
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.floor(widthPx * dpr));
    this.canvas.height = Math.max(1, Math.floor(heightPx * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Ensure odd dimensions so the player sits cleanly at exact viewport center
    let cols = Math.max(15, Math.floor(widthPx / this.cellW));
    let rows = Math.max(9, Math.floor(heightPx / this.cellH));
    if (cols % 2 === 0) cols = Math.max(15, cols - 1);
    if (rows % 2 === 0) rows = Math.max(9, rows - 1);

    this.cols = cols;
    this.rows = rows;
    this.offsetX = Math.floor((widthPx - cols * this.cellW) / 2);
    this.offsetY = Math.floor((heightPx - rows * this.cellH) / 2);

    this.ctx.fillStyle = "#080b0e";
    this.ctx.fillRect(0, 0, widthPx, heightPx);

    return { cols, rows };
  }

  applyFrame(full: boolean, cols: number, rows: number, patches: readonly CellPatch[]): void {
    if (full || cols !== this.cols || rows !== this.rows || this.cells.length !== cols * rows) {
      this.cols = cols;
      this.rows = rows;
      this.cells = new Array(cols * rows);
    }

    this.ctx.font = `${this.fontSize}px "JetBrains Mono", "Fira Code", "DejaVu Sans Mono", Menlo, Consolas, monospace`;
    this.ctx.textAlign = "center";
    this.ctx.textBaseline = "middle";

    for (const patch of patches) {
      if (patch.x < 0 || patch.y < 0 || patch.x >= cols || patch.y >= rows) continue;
      this.cells[patch.y * cols + patch.x] = patch.cell;
      this.drawCell(patch.x, patch.y, patch.cell);
    }
  }

  private drawCell(vx: number, vy: number, cell: GridCell): void {
    const px = this.offsetX + vx * this.cellW;
    const py = this.offsetY + vy * this.cellH;

    this.ctx.fillStyle = cell.bg;
    this.ctx.fillRect(px, py, this.cellW, this.cellH);

    this.ctx.fillStyle = cell.fg;
    this.ctx.fillText(cell.g, px + this.cellW / 2, py + this.cellH / 2 + 1);
  }

  pixelToCell(clientX: number, clientY: number): { vx: number; vy: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    const lx = clientX - rect.left - this.offsetX;
    const ly = clientY - rect.top - this.offsetY;
    const vx = Math.floor(lx / this.cellW);
    const vy = Math.floor(ly / this.cellH);
    if (vx < 0 || vy < 0 || vx >= this.cols || vy >= this.rows) return null;
    return { vx, vy };
  }

  getCell(vx: number, vy: number): GridCell | undefined {
    if (vx < 0 || vy < 0 || vx >= this.cols || vy >= this.rows) return undefined;
    return this.cells[vy * this.cols + vx];
  }
}
