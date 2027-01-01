import { expect, test } from "bun:test";
import { ONE_BADGE } from "../src/clip.ts";
import { encodeRow, film, setFilm } from "../src/film.ts";
import { encodeName } from "../src/name.ts";
import { PIXELS } from "../src/panel.ts";
import { BadgeClient, StoredObject } from "../src/protocol.ts";
import { addBadge, freePlace, hasMembers, onRow, progressAt, removeAll, swap } from "../src/row.ts";
import { Simulator } from "../src/simulator.ts";
import { change, state } from "../src/state.ts";
import { describeProgress } from "../src/sync.ts";
import { picturePage } from "./badge.ts";

const NAME = encodeName([picturePage(7, 15)]);

/** Lights one more column with every step, so that all films differ. */
function wideFilm(columns: readonly number[]): void {
  const row = columns.map((lit) => [Float32Array.from({ length: PIXELS }, (_, i) => (i % 44 < lit ? 1 : 0))]);
  const parts = encodeRow(row, "Smooth", { frameMillis: 40, blends: false });
  setFilm({ dithering: "Smooth", layout: ONE_BADGE.layout, parts, place: 0 });
}

/** Resolves when all of the badges at `places` have their part. */
function saved(...places: number[]): Promise<void> {
  return new Promise((resolve) => {
    const check = (): void => {
      if (!places.every((place) => progressAt(place) === "done")) return;
      stop();
      resolve();
    };
    const stop = onRow(check);
  });
}

/** A badge that has a name already. */
async function newMember(): Promise<Simulator> {
  const simulator = new Simulator();
  await new BadgeClient(simulator).store(StoredObject.Name, NAME);
  return simulator;
}

/** What a badge stores, over a connection of its own. */
async function stored(simulator: Simulator, object: 1 | 3): Promise<Uint8Array> {
  const { onPacket } = simulator;
  const bytes = await new BadgeClient(simulator).read(object);
  simulator.onPacket = onPacket;
  return bytes;
}

test("each badge of a row gets its part, follows the film and keeps its name", async () => {
  wideFilm([3, 9]);
  const badges = [await newMember(), await newMember()] as const;
  let isSaved = saved(0, 1);
  await Promise.all(badges.map((badge, place) => addBadge(badge, place)));
  await isSaved;
  const films = async (): Promise<Uint8Array[]> =>
    Promise.all(badges.map((b) => stored(b, StoredObject.Film)));
  expect(await films()).toEqual(film?.parts ?? []);

  isSaved = saved(0, 1);
  wideFilm([5, 12]);
  change({ brightness: 1 });
  await isSaved;
  expect(await films()).toEqual(film?.parts ?? []);

  isSaved = saved(0, 1);
  swap(0, 1);
  await isSaved;
  expect(await films()).toEqual([...(film?.parts ?? [])].reverse());
  for (const badge of badges) expect(await stored(badge, StoredObject.Name)).toEqual(NAME);
  removeAll();
});

test("a part has one badge at most", async () => {
  wideFilm([3, 9]);
  const isSaved = saved(0);
  await addBadge(await newMember(), 0);
  await isSaved;
  expect(addBadge(await newMember(), 0)).rejects.toThrow("already");
  expect(freePlace()).toBe(1);
  removeAll();
  expect(freePlace()).toBe(0);
});

test("a badge on a cable that is pulled leaves its part to another one", async () => {
  wideFilm([3, 9]);
  const badge = await newMember();
  const isSaved = saved(1);
  await addBadge(badge, 1);
  await isSaved;
  badge.onClose();
  expect(progressAt(1)).toBeNull();
});

test("badges without a part are let go", async () => {
  wideFilm([3, 9]);
  const isSaved = saved(1);
  await addBadge(await newMember(), 1);
  await isSaved;
  wideFilm([3]);
  change({ pages: state.pages });
  expect(hasMembers()).toBe(false);
  setFilm(null);
});

test("a badge that got its part may need an update to show it", () => {
  expect(describeProgress("done", false)).toBe("Saved on your badge");
  expect(describeProgress("done", true)).toContain("Update");
});
