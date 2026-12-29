import { GoogleGenAI, Modality } from '@google/genai';
import sharp from 'sharp';

/**
 * CAD mode — a garment photo becomes a FASHION TECHNICAL FLAT: front and back views
 * side by side, black line art on white, as used in a factory tech pack.
 *
 * Two calls, because one is not reliable on real warehouse photos (tags, boards,
 * folded garments). Tested 28-Dec-2026 on real articles: an image model asked
 * directly for a flat guesses the construction and gets it wrong — it turned a
 * kurta into a button-front shirt-dress with pockets, and cut jeans off at the shin.
 *   1. SPEC  — a vision model (GEMINI_MODEL) reads the photo and writes down only
 *              the construction it can see, plus what the garment does NOT have.
 *   2. DRAW  — the image model (GEMINI_CAD_MODEL, default gemini-3-pro-image) draws
 *              the flat from the photo AND that spec. With the spec, the same photos
 *              came back correct. gemini-3-pro-image kept the art pure black-and-white
 *              where the flash image models slipped colour and text labels in.
 * If the spec call fails, the drawing still runs from the photo alone (logged).
 */

const CAD_IMAGE_MODEL = process.env.GEMINI_CAD_MODEL || 'gemini-3-pro-image';
const CAD_SPEC_MODEL = process.env.GEMINI_CAD_SPEC_MODEL || process.env.GEMINI_MODEL || 'gemini-2.5-pro';

// Front + back side by side: a 4:3 landscape canvas, normalized to fixed pixels so
// every CAD sheet is the same size.
const CAD_ASPECT = '4:3';
const CAD_OUTPUT_WIDTH = Number(process.env.MODELGEN_CAD_OUTPUT_WIDTH) || 1600;
const CAD_OUTPUT_HEIGHT = Number(process.env.MODELGEN_CAD_OUTPUT_HEIGHT) || 1200;
const CAD_DRAW_ATTEMPTS = 2;

const GEMINI_INPUT_MIMES = new Set([
  'image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif',
]);

let client: GoogleGenAI | null = null;
function getClient(): GoogleGenAI {
  if (!client) {
    const apiKey = process.env.GEMINIAPI_KEY || process.env.GOOGLE_API_KEY || '';
    if (!apiKey) throw new Error('GOOGLE_API_KEY is not set. Add it to .env');
    client = new GoogleGenAI({ apiKey });
  }
  return client;
}

async function toGeminiImage(buf: Buffer, mime: string): Promise<{ mimeType: string; data: string }> {
  if (GEMINI_INPUT_MIMES.has((mime || '').toLowerCase())) {
    return { mimeType: mime, data: buf.toString('base64') };
  }
  try {
    const png = await sharp(buf).png().toBuffer();
    return { mimeType: 'image/png', data: png.toString('base64') };
  } catch {
    return { mimeType: mime, data: buf.toString('base64') };
  }
}

export const CAD_SPEC_PROMPT = `You are an apparel technical designer. Study the garment in this photo. Ignore tags, labels, safety pins, whiteboards, paper, people, hands, packaging and the background. If a catalogue picture lies on top of the garment, describe the GARMENT, not the picture.
Write a precise construction spec, one short line per item, with ONLY what you can actually see (write "not visible" otherwise):
Garment type; Fit/silhouette; Length; Neckline/collar; Front opening/placket (type, length, button count); Sleeves (length, cuff/hem); Pockets (type, count, position) or none; Waistband/belt loops/fly (bottoms); Seams/panels/darts/yokes; Hem shape and side slits; Embellishment (type, exact position, size), e.g. embroidery, tassels, patches; Wash/distress (type, position); Anything distinctive.
End with one line: MUST NOT ADD: <features this garment clearly does NOT have, e.g. buttons, pockets, collar>.`;

export function buildCadPrompt(spec?: string, specialInstructions?: string): string {
  const specBlock = spec?.trim()
    ? `\n\nCONSTRUCTION SPEC (verified from the photo; it OVERRIDES your own guess. Draw exactly these features, and nothing listed under MUST NOT ADD):\n${spec.trim()}`
    : '';
  const extra = specialInstructions?.trim() ? `\n\nADDITIONAL INSTRUCTIONS FROM THE DESIGNER:\n${specialInstructions.trim()}` : '';
  return `You are a senior apparel CAD designer. Produce a FASHION TECHNICAL FLAT (CAD flat sketch) of the garment in the SOURCE_IMAGE, the kind used in a factory tech pack.

OUTPUT:
- Two views side by side on one canvas: FRONT view on the left, BACK view on the right, same scale, aligned at the top, with clear space between them.
- NO captions or labels: do NOT write "FRONT", "BACK", "FRONT VIEW", "BACK VIEW" or any title, number or note on the canvas. The only lettering allowed is text that is physically printed or embroidered on the garment itself.
- Pure black vector-style line drawing on a pure white background. Uniform clean outlines (heavier outer silhouette, thinner inner construction lines).
- Flat and symmetrical, laid out straight as if on a table: no perspective, no folds, no draping, no wrinkles, no body, no mannequin, no hanger.
- NO shading, NO gradients, NO colour fill, NO texture, NO photo realism, NO shadows. White inside the garment.
- Stitching and topstitching as fine dashed lines running parallel to the seams.

CONSTRUCTION FIDELITY (most important):
- Copy the real construction from the photo exactly: silhouette and fit, length, neckline/collar type, placket and button count, sleeve length and cuff, pockets (type, count, position), waistband, belt loops, fly, yokes, darts, panels, seams, slits, hems, rivets, trims and any embroidery outlines.
- Do NOT invent features that are not in the photo, and do NOT drop features that are. For the back view, draw the standard back construction for this garment type when the photo does not show the back.
- Embroidery or prints: draw only their outline, at the same position and size.

IGNORE in the photo: price/hang/size tags, stickers, labels, safety pins, whiteboards, paper, people, hands, table, background clutter, packaging.

Before finishing, check: no caption, label, measurement, arrow, logo or watermark anywhere outside the garment; the drawing is pure black line art on white.${specBlock}${extra}`;
}

async function writeSpec(ai: GoogleGenAI, image: { mimeType: string; data: string }): Promise<string> {
  try {
    const res: any = await (ai.models as any).generateContent({
      model: CAD_SPEC_MODEL,
      contents: [{ role: 'user', parts: [{ inlineData: image }, { text: CAD_SPEC_PROMPT }] }],
    });
    const spec = String(res?.text ?? '').trim();
    console.log(`[ModelGen:CAD] spec from ${CAD_SPEC_MODEL}: ${spec.length} chars`);
    return spec;
  } catch (e: any) {
    console.warn(`[ModelGen:CAD] spec step failed on ${CAD_SPEC_MODEL}, drawing from the photo alone:`, e?.message || e);
    return '';
  }
}

/** Garment photo -> technical flat PNG (front + back, 1600x1200 by default). */
export async function runCadGeneration(
  imageBuffer: Buffer,
  mimeType: string,
  specialInstructions?: string,
): Promise<Buffer> {
  const ai = getClient();
  const image = await toGeminiImage(imageBuffer, mimeType);
  const spec = await writeSpec(ai, image);

  // The image model sometimes answers with no image (seen: finishReason MAX_TOKENS).
  // Retry the drawing alone, so the spec is not paid for twice.
  let reason: string | undefined;
  for (let attempt = 1; attempt <= CAD_DRAW_ATTEMPTS; attempt++) {
    console.log(`[ModelGen:CAD] Calling ${CAD_IMAGE_MODEL} (spec: ${spec ? 'yes' : 'no'}, attempt ${attempt}/${CAD_DRAW_ATTEMPTS})`);
    const res: any = await (ai.models as any).generateContent({
      model: CAD_IMAGE_MODEL,
      contents: [{
        role: 'user',
        parts: [
          { text: 'SOURCE_IMAGE follows.' },
          { inlineData: image },
          { text: buildCadPrompt(spec, specialInstructions) },
        ],
      }],
      config: {
        responseModalities: [Modality.IMAGE],
        imageConfig: { aspectRatio: CAD_ASPECT },
      },
    });

    for (const cand of res?.candidates ?? []) {
      for (const part of cand?.content?.parts ?? []) {
        if (part?.inlineData?.data) {
          const raw = Buffer.from(part.inlineData.data, 'base64');
          try {
            // 'contain' on white: never crop a sleeve or hem off the sheet.
            return await sharp(raw)
              .resize(CAD_OUTPUT_WIDTH, CAD_OUTPUT_HEIGHT, { fit: 'contain', background: '#ffffff' })
              .png()
              .toBuffer();
          } catch (e: any) {
            console.warn('[ModelGen:CAD] resize failed, returning the original image:', e?.message || e);
            return raw;
          }
        }
      }
    }
    reason = res?.candidates?.[0]?.finishReason;
    console.warn(`[ModelGen:CAD] No image in response (attempt ${attempt}). finishReason:`, reason);
  }
  throw new Error(`The CAD model returned no image${reason ? ` (${reason})` : ''}.`);
}
