import { expect, test } from "bun:test";
import { type Clip, renderClip, rowWidth } from "../src/clip.ts";
import { encodeRow, type Frame } from "../src/film.ts";
import { HEIGHT, PIXELS, WIDTH } from "../src/panel.ts";
import { StoredObject } from "../src/protocol.ts";
import { newBadge } from "./badge.ts";

const PACE = { frameMillis: 40, blends: false };
const CROP = { zoom: 1, x: 0.5, y: 0.5, isInverted: false };

/** The number of frames in an encoded film. */
const count = (bytes: Uint8Array): number => new DataView(bytes.buffer, bytes.byteOffset).getUint16(2, true);

/** A clip as large as a row of badges, in which `lit` columns are bright. */
function clipOf(badges: number, lit: readonly number[]): Clip {
  const width = rowWidth(badges);
  const frame = Uint8Array.from({ length: width * HEIGHT }, (_, i) => (lit.includes(i % width) ? 255 : 0));
  return { width, height: HEIGHT, frames: [frame], pace: PACE };
}

const litColumns = (frame: Frame | undefined): number[] =>
  Array.from({ length: WIDTH }, (_, x) => x).filter((x) => (frame?.[x] ?? 0) > 0.5);

test("each badge gets its part of a clip, without what lies between them", () => {
  // The last column of the left badge, three in the gap, and the first of the right one.
  const [left, right] = renderClip(clipOf(2, [0, 43, 44, 48, 51, 52, 95]), CROP, 2);
  expect(litColumns(left?.[0])).toEqual([0, 43]);
  expect(litColumns(right?.[0])).toEqual([0, 43]);
});

test("a single badge shows the whole clip", () => {
  const parts = renderClip(clipOf(1, [0, 20, 43]), CROP);
  expect(parts.map((frames) => litColumns(frames[0]))).toEqual([[0, 20, 43]]);
});

test("all parts have as many frames as the one with the least room", () => {
  let seed = 1;
  const noise = (): number => {
    seed = (seed * 48_271) % 2_147_483_647;
    return seed / 2_147_483_647;
  };
  const dark = Array.from({ length: 2000 }, () => new Float32Array(PIXELS));
  const busy = dark.map((frame) => frame.map(noise));
  const [left, right] = encodeRow([dark, busy], "Smooth", PACE).map(count);
  expect(left).toBe(right as number);
  expect(left).toBeLessThan(2000);
  expect(left).toBeGreaterThan(100);
}, 60_000);

test("a badge plays a part by the clock, and other films picture by picture", async () => {
  // Every frame lights one column more.
  const frames = Array.from({ length: 40 }, (_, n) =>
    Float32Array.from({ length: PIXELS }, (__, i) => (i % WIDTH <= n ? 1 : 0)),
  );
  const START = 100_000;
  const litAfterPause = async (bytes: Uint8Array | undefined): Promise<number> => {
    if (!bytes) throw new Error("There is no film");
    const { badge, simulator } = newBadge();
    simulator.frame(START);
    await badge.store(StoredObject.Film, bytes);
    simulator.frame(START);
    // The fifth picture is due. Within two frames, the badge has caught up.
    simulator.frame(START + 170);
    return [...simulator.frame(START + 170)].slice(0, WIDTH).filter((light) => light > 0).length;
  };
  expect(await litAfterPause(encodeRow([frames, frames], "Smooth", PACE)[0])).toBe(5);
  expect(await litAfterPause(encodeRow([frames], "Smooth", PACE)[0])).toBeLessThan(5);
});
