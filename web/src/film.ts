/** The film for the badge, see core/src/film.rs for the format. */

import { LAYOUTS, type Layout } from "./clip.ts";
import { HEIGHT, MAX_LEVEL, PIXELS, WIDTH } from "./panel.ts";
import { MAX_FILM_BYTES } from "./protocol.ts";
import { encodePictures } from "./simulator.ts";
import { load, save } from "./storage.ts";

/** Perceived brightness of each pixel, 0 to 1, row by row. */
export type Frame = Float32Array;

const HEADER = 8;

/** How shades of grey become LED levels: rounded, or dithered with a Bayer matrix or by Atkinson. */
export const DITHERINGS = ["Smooth", "Grid", "Grain"] as const;
export type Dithering = (typeof DITHERINGS)[number];

export interface Film {
  dithering: Dithering;
  layout: Layout;
  /** One for each badge, from left to right or from top to bottom. */
  parts: Uint8Array[];
  /** The part for the badge of device.ts, from 0. */
  place: number;
}

const KEY = "film";
export let film: Film | null = null;

/** Whether the film is for several badges. It then runs on its own, never behind a name. */
export function isWide(): boolean {
  return film !== null && film.parts.length > 1;
}

/** The part that the display shows, from 0. */
export let shownPlace = 0;

export function showPlace(place: number): void {
  shownPlace = place;
}

/** The film for the display. */
export function shownBytes(): Uint8Array | null {
  return film?.parts[shownPlace] ?? film?.parts[0] ?? null;
}

/** The film for the badge of device.ts. */
export function filmBytes(): Uint8Array | null {
  return film?.parts[film.place] ?? null;
}

/** Does not call the change listeners. The caller goes on to change what is shown, which does. */
export function setFilm(next: Film | null): void {
  film = next;
  if (!next) {
    save(KEY, null);
    return;
  }
  const data = next.parts.map((bytes) => {
    let text = "";
    for (const byte of bytes) text += String.fromCharCode(byte);
    return btoa(text);
  });
  save(KEY, { dithering: next.dithering, data, place: next.place, layout: next.layout });
}

/** Loads the saved film. If another tab saved it, this one stays with its part, because it may have another badge. */
export function restoreFilm(): void {
  const place = film?.place ?? 0;
  const keepsPlace = film !== null;
  film = parseFilm(load(KEY));
  if (keepsPlace && film?.parts[place]) film = { ...film, place };
  if (!keepsPlace) shownPlace = film?.place ?? 0;
}

function parseFilm(value: unknown): Film | null {
  if (typeof value !== "object" || value === null || !("dithering" in value && "data" in value)) return null;
  const { data } = value;
  const dithering = DITHERINGS.find((name) => name === value.dithering);
  // Up to version 1.4, a film had only one part.
  const texts: unknown[] = Array.isArray(data) ? data : [data];
  if (!dithering || !texts.every((text) => typeof text === "string")) return null;
  const place = "place" in value && typeof value.place === "number" ? value.place : 0;
  const layout = LAYOUTS.find((name) => "layout" in value && name === value.layout) ?? "Side by side";
  try {
    const parts = texts.map((text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0)));
    // Up to version 1.2, films had another layout.
    return !parts[place] || parts.some((bytes) => bytes[1] === 0)
      ? null
      : { dithering, layout, parts, place };
  } catch {
    return null;
  }
}

/** Identifies a film by its length and header, which holds a CRC-32. `start` may be longer than the header. */
export function filmId(length: number, start: Uint8Array): string {
  return `${length}:${start.slice(0, HEADER).join()}`;
}

export interface Pace {
  frameMillis: number;
  /** Fade from each frame to the next. */
  blends: boolean;
}

/** What finds no room gets less detail, and at last the frames at the end are left out. */
export function encodeFilm(
  frames: readonly Frame[],
  dithering: Dithering,
  { frameMillis, blends }: Pace,
  isPart = false,
): Uint8Array {
  const pictures = new Uint8Array(frames.length * PIXELS);
  frames.forEach((frame, n) => {
    const dots = dither(frame, dithering);
    for (let i = 0; i < PIXELS; i++) {
      const at = (i % HEIGHT) * WIDTH + Math.floor(i / HEIGHT);
      pictures[n * PIXELS + i] = Math.round((dots[at] ?? 0) * 255);
    }
  });
  const max = dithering === "Smooth" ? MAX_LEVEL : 1;
  return encodePictures(pictures, frameMillis, max, blends, isPart, MAX_FILM_BYTES);
}

/**
 * Encodes a wide film, given as the frames for each badge in the row. The badges keep in
 * step only if all parts have the same number of frames.
 */
export function encodeRow(
  row: readonly (readonly Frame[])[],
  dithering: Dithering,
  pace: Pace,
): Uint8Array[] {
  const encode = (count?: number): Uint8Array[] =>
    row.map((frames) => encodeFilm(frames.slice(0, count), dithering, pace, row.length > 1));
  let parts = encode();
  for (;;) {
    const counts = parts.map(frameCount);
    const fewest = Math.min(...counts);
    if (counts.every((count) => count === fewest)) return parts;
    parts = encode(fewest);
  }
}

function frameCount(bytes: Uint8Array): number {
  return (bytes[2] ?? 0) + (bytes[3] ?? 0) * 256;
}

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** Turns shades into dots that are on or off, except for "Smooth". */
function dither(frame: Frame, dithering: Dithering): Frame {
  if (dithering === "Smooth") return frame;
  // The eye averages the light of neighbouring dots, not their perceived
  // brightness, so dithering has to work with light.
  const light = frame.map((brightness) => brightness ** 2);
  if (dithering === "Grid") {
    return light.map((value, i) => {
      const threshold = BAYER[(Math.floor(i / WIDTH) % 4) * 4 + ((i % WIDTH) % 4)] ?? 0;
      return value > (threshold + 0.5) / 16 ? 1 : 0;
    });
  }
  // Atkinson: six neighbours each take an eighth of the error. The rest is
  // dropped, which adds contrast.
  return light.map((_, i) => {
    const value = light[i] ?? 0;
    const lit = value > 0.5 ? 1 : 0;
    const x = i % WIDTH;
    for (const [dx, dy] of [
      [1, 0],
      [2, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
      [0, 2],
    ] as const) {
      const at = i + dy * WIDTH + dx;
      if (x + dx >= 0 && x + dx < WIDTH && at < PIXELS) light[at] = (light[at] ?? 0) + (value - lit) / 8;
    }
    return lit;
  });
}
