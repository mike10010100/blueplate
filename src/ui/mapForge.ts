import {
  applyForgeBrush,
  BIOME_THEMES,
  FORGE_GRID,
  FORGE_HALF_EXTENT,
  type ForgeBrushTool,
  type ForgeMapData,
} from '../sim/customMap';

function hexToRgb(hex: number): [number, number, number] {
  return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
}

function lerpRgb(
  a: [number, number, number],
  b: [number, number, number],
  t: number,
): [number, number, number] {
  const c = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * c),
    Math.round(a[1] + (b[1] - a[1]) * c),
    Math.round(a[2] + (b[2] - a[2]) * c),
  ];
}

/**
 * Renders the live 2D Topographic Elevation Heatmap + 10m Contours + Mirrored Base & Structure Markers
 * onto the Map Forge HTMLCanvasElement!
 */
export function drawMapForgeCanvas(
  canvas: HTMLCanvasElement,
  data: ForgeMapData,
  hoverCell: { gx: number; gz: number } | null,
  brushRadiusCells: number,
  mirrorCtf: boolean,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  const theme = BIOME_THEMES[data.biome];
  const cVal = hexToRgb(theme.valleyHex);
  const cMid = hexToRgb(theme.midTerrainHex);
  const cPeak = hexToRgb(theme.peakHex);
  const cContour = hexToRgb(theme.contourHex);

  const img = ctx.createImageData(w, h);
  const px = img.data;
  const gMax = FORGE_GRID - 1;

  for (let py = 0; py < h; py++) {
    const v = (py / (h - 1)) * gMax;
    const iz = Math.min(gMax - 1, Math.floor(v));
    const tz = v - iz;
    for (let pxIdx = 0; pxIdx < w; pxIdx++) {
      const u = (pxIdx / (w - 1)) * gMax;
      const ix = Math.min(gMax - 1, Math.floor(u));
      const tx = u - ix;

      const h00 = data.heights[iz * FORGE_GRID + ix];
      const h10 = data.heights[iz * FORGE_GRID + ix + 1];
      const h01 = data.heights[(iz + 1) * FORGE_GRID + ix];
      const h11 = data.heights[(iz + 1) * FORGE_GRID + ix + 1];
      const elev = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;

      let rgb: [number, number, number];
      if (elev < 48) {
        rgb = lerpRgb(cVal, cMid, (elev - 8) / 40);
      } else {
        rgb = lerpRgb(cMid, cPeak, (elev - 48) / 60);
      }

      // Crisp 10m topographic elevation contour lines
      const mod10 = Math.abs((elev % 10) - 5);
      if (mod10 > 4.45) {
        rgb = lerpRgb(rgb, cContour, 0.52);
      }

      const off = (py * w + pxIdx) * 4;
      px[off] = rgb[0];
      px[off + 1] = rgb[1];
      px[off + 2] = rgb[2];
      px[off + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);

  // Subtle center midfield crosshair
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(w * 0.5, 0);
  ctx.lineTo(w * 0.5, h);
  ctx.moveTo(0, h * 0.5);
  ctx.lineTo(w, h * 0.5);
  ctx.stroke();

  const worldToCanvas = (wx: number, wz: number): [number, number] => [
    ((wx + FORGE_HALF_EXTENT) / (2 * FORGE_HALF_EXTENT)) * w,
    ((wz + FORGE_HALF_EXTENT) / (2 * FORGE_HALF_EXTENT)) * h,
  ];

  // Diamond Sword (+Z, bottom) & Blood Eagle (-Z, top) Flag Stands
  const [dsX, dsY] = worldToCanvas(0, 300);
  const [beX, beY] = worldToCanvas(0, -300);
  ctx.fillStyle = '#26ecff';
  ctx.strokeStyle = '#041220';
  ctx.lineWidth = 2;
  ctx.fillRect(dsX - 6, dsY - 6, 12, 12);
  ctx.strokeRect(dsX - 6, dsY - 6, 12, 12);

  ctx.fillStyle = '#ff365d';
  ctx.fillRect(beX - 6, beY - 6, 12, 12);
  ctx.strokeRect(beX - 6, beY - 6, 12, 12);

  // Custom placed Spires / Arches
  for (const s of data.structures) {
    const [sx, sy] = worldToCanvas(s.x, s.z);
    ctx.fillStyle = s.kind === 'arch' ? '#ffb84d' : '#ffffff';
    ctx.strokeStyle = '#041220';
    ctx.lineWidth = 1.5;
    if (s.kind === 'arch') {
      ctx.fillRect(sx - 10, sy - 3, 20, 6);
      ctx.strokeRect(sx - 10, sy - 3, 20, 6);
    } else {
      ctx.beginPath();
      ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  }

  // Live brush cursor (+ 180° mirrored symmetry ghost ring!)
  if (hoverCell) {
    const radPx = (brushRadiusCells / gMax) * w;
    const drawRing = (gx: number, gz: number, stroke: string) => {
      const cx = (gx / gMax) * w;
      const cy = (gz / gMax) * h;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(cx, cy, Math.max(5, radPx), 0, Math.PI * 2);
      ctx.stroke();
    };
    drawRing(hoverCell.gx, hoverCell.gz, '#ffffff');
    if (mirrorCtf) {
      drawRing(gMax - hoverCell.gx, gMax - hoverCell.gz, 'rgba(56, 232, 255, 0.85)');
    }
  }
}

/**
 * Attaches smooth pointer painting & hover preview onto the Map Forge canvas element.
 */
export function bindMapForgeCanvas(
  canvas: HTMLCanvasElement,
  getData: () => ForgeMapData,
  getOpts: () => { tool: ForgeBrushTool; radiusCells: number; mirrorCtf: boolean },
  onMutated: () => void,
): void {
  let painting = false;
  let hover: { gx: number; gz: number } | null = null;

  const cellFromEvent = (e: PointerEvent): { gx: number; gz: number } => {
    const rect = canvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)));
    return {
      gx: nx * (FORGE_GRID - 1),
      gz: ny * (FORGE_GRID - 1),
    };
  };

  const redraw = () => {
    const o = getOpts();
    drawMapForgeCanvas(canvas, getData(), hover, o.radiusCells, o.mirrorCtf);
  };

  const strokeAt = (e: PointerEvent, singleClick: boolean) => {
    const cell = cellFromEvent(e);
    hover = cell;
    const o = getOpts();
    if ((o.tool === 'spire' || o.tool === 'arch') && !singleClick) {
      redraw();
      return;
    }
    applyForgeBrush(getData(), {
      tool: o.tool,
      gx: cell.gx,
      gz: cell.gz,
      radiusCells: o.radiusCells,
      strength: singleClick ? 9.5 : 3.2,
      mirrorCtf: o.mirrorCtf,
    });
    redraw();
    onMutated();
  };

  canvas.addEventListener('pointerdown', (e) => {
    painting = true;
    canvas.setPointerCapture?.(e.pointerId);
    strokeAt(e, true);
  });
  canvas.addEventListener('pointermove', (e) => {
    if (painting) {
      strokeAt(e, false);
    } else {
      hover = cellFromEvent(e);
      redraw();
    }
  });
  canvas.addEventListener('pointerup', () => {
    painting = false;
  });
  canvas.addEventListener('pointerleave', () => {
    painting = false;
    hover = null;
    redraw();
  });

  redraw();
}
