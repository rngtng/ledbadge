/**
 * Several badges that are connected at the same time, each for its part of a wide film.
 *
 * They get only the film and the brightness, and keep their name and everything else.
 * The badge of device.ts, which gets all that the user makes, can be one of the row.
 * Its part is `film.place`.
 */

import { connection } from "./device.ts";
import { film, filmId, isWide, setFilm, shownPlace } from "./film.ts";
import { BadgeClient, StoredObject, type Transport } from "./protocol.ts";
import { FILM } from "./scenes.ts";
import { notifyChange, onChange, state } from "./state.ts";
import { type Content, type Known, type Progress, Sync } from "./sync.ts";

interface Member {
  place: number;
  transport: Transport;
  badge: BadgeClient;
  /** Of its firmware. */
  version: string;
  /** Updated by `sync`, so the next one knows what is missing. */
  known: Known;
  /** Null while there is no connection. */
  sync: Sync | null;
  progress: Progress | "reconnecting";
}

const SYNC_DELAY_MILLIS = 700;
const RECONNECT_PAUSE_MILLIS = 1000;
const RECONNECT_MILLIS = 120_000;
/** One object, because a `Sync` compares by identity. */
const SHOWING = { scene: FILM };

const members = new Set<Member>();
const listeners = new Set<() => void>();

/** Calls `listener` whenever a badge comes, goes or makes progress. Returns a function that stops it. */
export function onRow(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function report(): void {
  for (const listener of listeners) listener();
}

function mainPlace(): number | null {
  const isThere = connection.kind === "connected" || connection.kind === "reconnecting";
  return film && isThere ? film.place : null;
}

function memberAt(place: number): Member | undefined {
  return [...members].find((member) => member.place === place);
}

/** Whether badges are connected only for their part. */
export function hasMembers(): boolean {
  return members.size > 0;
}

export function hasMember(place: number): boolean {
  return memberAt(place) !== undefined;
}

/** What the badge for a part is doing, or null if there is none. */
export function progressAt(place: number): Member["progress"] | null {
  if (mainPlace() === place) return connection.kind === "connected" ? connection.progress : "reconnecting";
  return memberAt(place)?.progress ?? null;
}

/** The version of the firmware on the badge for a part, or "" if there is none. */
export function versionAt(place: number): string {
  if (mainPlace() === place && connection.kind === "connected") return connection.hello.version;
  return memberAt(place)?.version ?? "";
}

/** The part for the next badge: the one on the display, or else the first without a badge. */
export function freePlace(): number | null {
  const places = [shownPlace, ...(film?.parts.keys() ?? [])];
  return places.find((place) => film?.parts[place] && progressAt(place) === null) ?? null;
}

/** To be called before the badge of device.ts connects. */
export function takeFreePlace(): void {
  const place = freePlace();
  if (film && isWide() && place !== null) setFilm({ ...film, place });
}

/** Sends the badge its part, and from then on every change of it. */
export async function addBadge(transport: Transport, place: number): Promise<void> {
  if (progressAt(place) !== null) {
    transport.close();
    throw new Error("Another badge has this part already");
  }
  const badge = new BadgeClient(transport);
  const member: Member = { place, transport, badge, version: "", known: {}, sync: null, progress: "waiting" };
  members.add(member);
  report();
  try {
    await start(member);
  } catch (error) {
    remove(member);
    throw error;
  }
}

/** Reads what the badge has and brings it up to date. */
async function start(member: Member): Promise<void> {
  const { badge, transport } = member;
  let isClosed = false;
  transport.onClose = () => {
    isClosed = true;
    badge.failAll(new Error("The connection was lost"));
    // Until the sync runs, the caller deals with it.
    if (members.has(member) && member.badge === badge && member.sync) void reconnect(member);
  };
  ({ version: member.version } = await badge.hello());
  await badge.setTime(new Date());
  const { brightness } = await badge.settings();
  const { length, data } = await badge.peek(StoredObject.Film);
  if (isClosed || !members.has(member)) throw new Error("The connection was lost");
  // Patterns and backdrop are the badge's own. The sync takes them for equal.
  member.known = { patterns: "", backdrop: 0, brightness, film: filmId(length, data) };
  const onProgress = (progress: Progress): void => {
    member.progress = progress;
    report();
  };
  member.sync = new Sync(badge, member.known, () => contentFor(member), SYNC_DELAY_MILLIS, onProgress);
  onProgress("waiting");
  member.sync.push();
}

function contentFor({ place }: Member): Content {
  const { brightness } = state;
  const part = film?.parts[place] ?? null;
  return { name: null, patterns: "", backdrop: 0, brightness, showing: SHOWING, film: part };
}

async function reconnect(member: Member): Promise<void> {
  member.sync?.stop();
  member.sync = null;
  member.progress = "reconnecting";
  report();
  const deadline = Date.now() + RECONNECT_MILLIS;
  // Over USB, the browser reports the badge when it is back.
  while (member.transport.reopen && members.has(member) && Date.now() < deadline) {
    const transport = await member.transport.reopen().catch(() => null);
    if (transport && !members.has(member)) transport.close();
    else if (transport) {
      Object.assign(member, { transport, badge: new BadgeClient(transport) });
      try {
        await start(member);
        return;
      } catch {
        member.badge.close();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, RECONNECT_PAUSE_MILLIS));
  }
  remove(member);
}

function remove(member: Member): void {
  if (!members.delete(member)) return;
  member.sync?.stop();
  member.badge.close();
  report();
}

/** Disconnects the badge for a part, unless it is the one of device.ts. */
export function removeBadge(place: number): void {
  const member = memberAt(place);
  if (member) remove(member);
}

export function removeAll(): void {
  for (const member of [...members]) remove(member);
}

/** Lets the badges for two parts change places. */
export function swap(a: number, b: number): void {
  const other = (place: number): number => (place === a ? b : place === b ? a : place);
  const main = mainPlace();
  for (const member of members) member.place = other(member.place);
  if (film && main !== null) setFilm({ ...film, place: other(main) });
  notifyChange();
  report();
}

onChange(() => {
  for (const member of [...members]) {
    // The film may have fewer parts than before, or the badge of device.ts has moved here.
    if (!isWide()) remove(member);
    else if (!film?.parts[member.place] || member.place === mainPlace()) {
      const place = freePlace();
      if (place === null) remove(member);
      else member.place = place;
    }
    member.sync?.push();
  }
});
