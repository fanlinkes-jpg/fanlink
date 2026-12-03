/**
 * El servidor manda fotogramas a 1x (screencast) y, con la pantalla quieta, una
 * captura nítida a 2x del mismo viewport. Si el buffer del canvas cambiara con
 * cada uno, el canvas se vaciaría y parpadearía. Aquí el buffer es siempre 2x
 * del tamaño lógico y solo cambia cuando cambia el viewport de verdad: el 1x se
 * pinta escalado al buffer y el 2x, nativo.
 */
export const SHARP_SCALE = 2;

type Size = { width: number; height: number };

export type FramePlan = {
  /** Tamaño lógico (1x) del viewport tras este fotograma. */
  logical: Size;
  /** Tamaño que debe tener el buffer del canvas. */
  buffer: Size;
};

export function planFrame(logical: Size | null, bitmap: Size): FramePlan {
  const isSharp =
    logical != null && bitmap.width === logical.width * SHARP_SCALE && bitmap.height === logical.height * SHARP_SCALE;
  const next = isSharp && logical ? logical : { width: bitmap.width, height: bitmap.height };
  return { logical: next, buffer: { width: next.width * SHARP_SCALE, height: next.height * SHARP_SCALE } };
}

/** Pinta el fotograma sin tocar el buffer salvo que cambie el viewport. */
export function paintFrameOnCanvas(
  canvas: HTMLCanvasElement,
  bitmap: ImageBitmap,
  logical: Size | null,
): Size {
  const plan = planFrame(logical, bitmap);
  if (canvas.width !== plan.buffer.width) canvas.width = plan.buffer.width;
  if (canvas.height !== plan.buffer.height) canvas.height = plan.buffer.height;
  const context = canvas.getContext("2d", { alpha: false });
  if (context) {
    context.imageSmoothingQuality = "high";
    context.drawImage(bitmap, 0, 0, plan.buffer.width, plan.buffer.height);
  }
  return plan.logical;
}
