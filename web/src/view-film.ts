import {
  type Arrangement,
  areaOf,
  type Clip,
  type Crop,
  LAYOUTS,
  type Layout,
  ONE_BADGE,
  openClip,
  positionOf,
  renderClip,
} from "./clip.ts";
import { connectPart, hasBluetooth, hasSerial } from "./connect.ts";
import { disconnect, onConnection } from "./device.ts";
import { button, choice, h, toast } from "./dom.ts";
import {
  DITHERINGS,
  type Dithering,
  encodeRow,
  type Frame,
  film,
  setFilm,
  shownPlace,
  showPlace,
} from "./film.ts";
import type { Leds } from "./leds.ts";
import { WIDTH } from "./panel.ts";
import { describeError, isNewer } from "./protocol.ts";
import { hasMember, onRow, progressAt, removeAll, removeBadge, swap, versionAt } from "./row.ts";
import { FILM } from "./scenes.ts";
import { change, show, state } from "./state.ts";
import { describeProgress } from "./sync.ts";

const OPEN_LABEL = "Open picture, GIF or video";
const MAX_BADGES = 4;
const MAX_GAP = 24;
const DEFAULT_CROP: Crop = { zoom: 1, x: 0.5, y: 0.5, isInverted: false };

/** What the film is made from. It is not saved, so after a reload only the finished film is left. */
let clip: Clip | null = null;
let crop = DEFAULT_CROP;
let dithering: Dithering = "Smooth";
/** The badges that show the film together. */
let arrangement = ONE_BADGE;
/** The frames for each badge, for the overview. */
let rendered: Frame[][] = [];

/** `panel` is the large display, on which the user can move the picture. */
export function filmView(panel: Leds, version: string): HTMLElement {
  dithering = film?.dithering ?? dithering;
  if (film) arrangement = { ...arrangement, badges: film.parts.length, layout: film.layout };
  const settings = h("div", { className: "settings" });

  const showFilm = (): void => {
    // A part of a film makes no sense behind a name.
    if (arrangement.badges > 1 && state.backdrop === FILM) change({ backdrop: null });
    show(state.backdrop === FILM ? { name: true } : { scene: FILM });
  };

  const makeFilm = (): void => {
    if (!clip) return;
    rendered = renderClip(clip, crop, arrangement);
    const parts = encodeRow(rendered, dithering, clip.pace);
    const last = parts.length - 1;
    showPlace(Math.min(shownPlace, last));
    setFilm({ dithering, layout: arrangement.layout, parts, place: Math.min(film?.place ?? 0, last) });
    showFilm();
  };

  const setBehindName = (isBehind: boolean): void => {
    if (isBehind !== (state.backdrop === FILM)) change({ backdrop: isBehind ? FILM : null });
    showFilm();
  };

  /** `label` is the control that did it. It gets the focus back, because the settings are built anew. */
  const arrange = (changes: Partial<Arrangement>, label: string): void => {
    if (!clip) return;
    arrangement = { ...arrangement, ...changes };
    // One badge cannot be above another.
    if (arrangement.badges === 1 && arrangement.layout === "Stacked") arrangement.layout = "Side by side";
    if (changes.layout) crop.zoom = startZoom(clip);
    crop.zoom = Math.max(crop.zoom, minZoom(clip));
    makeFilm();
    renderSettings();
    settings.querySelector<HTMLElement>(`[aria-label="${label}"] [aria-pressed="true"]`)?.focus();
  };

  const setPlace = (next: number): void => {
    showPlace(next);
    showFilm();
  };

  const open = async (file: File | undefined): Promise<void> => {
    // While one opens, another can still be dropped or pasted.
    if (!file || openButton.disabled) return;
    openButton.disabled = true;
    openButton.textContent = "Opening";
    try {
      const opened = await openClip(file);
      if (!view.isConnected) return;
      clip = opened;
      crop = { ...DEFAULT_CROP, zoom: startZoom(clip) };
      if (state.backdrop === FILM) change({ backdrop: null });
      makeFilm();
      renderSettings();
      scrollTo({ top: 0, behavior: "smooth" });
    } catch (error) {
      toast(`${describeError(error)}.`);
    }
    openButton.disabled = false;
    openButton.textContent = OPEN_LABEL;
  };

  const files = h("input", { type: "file", accept: "image/*,video/*", hidden: true });
  files.addEventListener("change", () => {
    void open(files.files?.[0]);
    // Otherwise choosing the same file again would not count as a change.
    files.value = "";
  });
  const openButton = button(OPEN_LABEL, film ? "" : "primary", () => files.click());

  const renderSettings = (): void => {
    panel.canvas.classList.toggle("drawable", clip !== null);
    settings.replaceChildren();
    if (!film) return;
    if (clip) {
      settings.append(
        ...cropControls(clip, makeFilm),
        row(
          "Dots",
          choice("Dots", DITHERINGS, DITHERINGS.indexOf(dithering), (index) => {
            dithering = DITHERINGS[index] ?? "Smooth";
            makeFilm();
          }),
        ),
        ...layoutControls(arrange, makeFilm),
      );
      if (arrangement.badges > 1 || arrangement.layout === "Upright") settings.append(overview(clip));
    }
    if (arrangement.badges > 1) {
      settings.append(
        row("On the display", choice("On the display", placeNames(arrangement), shownPlace, setPlace)),
        badgeList(placeNames(arrangement), version),
        h(
          "p",
          { className: "note" },
          "Every badge gets its own part and keeps its name. You can connect several at once, or one after the other. Badges on a cable play in step at once, the others when they are disconnected from Bluetooth. To connect one again that plays its part, hold its top button and open “Name”.",
        ),
        h(
          "p",
          { className: "note" },
          "To start the badges with the film, press the side button of each one while it runs.",
        ),
      );
      return;
    }
    settings.append(
      choice(
        "Where the film runs",
        ["Behind your name", "On its own"],
        Number(state.backdrop !== FILM),
        (index) => setBehindName(index === 0),
      ),
    );
  };
  renderSettings();
  if (film) showFilm();

  const view = h(
    "section",
    { className: "view" },
    h("h2", {}, "Your film"),
    settings,
    h("div", { className: "actions" }, openButton, files),
    h(
      "p",
      { className: "note" },
      "Up to a minute. The file stays on your device. Only the dots go to the badge.",
    ),
    h(
      "p",
      { className: "note" },
      "To start the badge with the film, let it run on its own and press the side button of the badge.",
    ),
  );

  // These listeners are outside of the view. The first event after the view was
  // replaced removes them.
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const whileOpen = (work: () => void): void => {
    if (view.isConnected) work();
    else lifetime.abort();
  };
  document.addEventListener("paste", (event) => whileOpen(() => void open(event.clipboardData?.files[0])), {
    signal,
  });
  document.addEventListener("dragover", (event) => whileOpen(() => event.preventDefault()), { signal });
  document.addEventListener(
    "drop",
    (event) =>
      whileOpen(() => {
        event.preventDefault();
        void open(event.dataTransfer?.files[0]);
      }),
    { signal },
  );
  addDragging(panel, signal, whileOpen, makeFilm);
  return view;
}

/** As seen by someone who looks at the badges. */
function placeNames({ badges, layout }: Arrangement): string[] {
  const [first, last] = layout === "Stacked" ? ["Top", "Bottom"] : ["Left", "Right"];
  return Array.from({ length: badges }, (_, i) =>
    i === 0 ? first : i === badges - 1 ? last : String(i + 1),
  );
}

function layoutControls(
  arrange: (changes: Partial<Arrangement>, label: string) => void,
  changed: () => void,
): HTMLElement[] {
  const { badges, layout, gap, top } = arrangement;
  const layouts: readonly Layout[] = badges > 1 ? LAYOUTS : ["Side by side", "Upright"];
  const layoutLabels = badges > 1 ? LAYOUTS : ["Lying", "Upright"];
  const controls = [
    row(
      "Badges",
      choice(
        "Badges",
        Array.from({ length: MAX_BADGES }, (_, i) => String(i + 1)),
        badges - 1,
        (index) => arrange({ badges: index + 1 }, "Badges"),
      ),
    ),
    row(
      "Layout",
      choice("Layout", layoutLabels, layouts.indexOf(layout), (index) =>
        arrange({ layout: layouts[index] ?? "Side by side" }, "Layout"),
      ),
    ),
  ];
  if (layout === "Upright") {
    controls.push(
      row(
        "This end is up",
        choice("This end is up", ["Left end", "Right end"], Number(top === "right"), (index) =>
          arrange({ top: index === 0 ? "left" : "right" }, "This end is up"),
        ),
      ),
    );
  }
  if (badges > 1) {
    const input = h("input", { type: "range", min: "0", max: String(MAX_GAP), step: "1" });
    input.valueAsNumber = gap;
    const label = h("span", {}, `Gap: ${gap}`);
    input.addEventListener("input", () => {
      arrangement = { ...arrangement, gap: input.valueAsNumber };
      label.textContent = `Gap: ${arrangement.gap}`;
      changed();
    });
    controls.push(h("label", { className: "row" }, label, input));
  }
  return controls;
}

/** Plays the film on all badges as they lie. The large display shows only one of them, and that lying. */
function overview({ pace }: Clip): HTMLElement {
  const canvas = h("canvas", { className: "overview", role: "img", ariaLabel: "The film on all badges" });
  const context = canvas.getContext("2d");
  const draw = (now: number): void => {
    if (!canvas.isConnected || !context) return;
    const { width, height } = areaOf(arrangement);
    if (canvas.width !== width || canvas.height !== height) {
      Object.assign(canvas, { width, height });
      canvas.style.width = `min(100%, ${(16 * width) / height}rem)`;
    }
    const image = context.createImageData(width, height);
    rendered.forEach((frames, badge) => {
      const frame = frames[Math.floor(now / pace.frameMillis) % frames.length];
      frame?.forEach((brightness, i) => {
        const { x, y } = positionOf(i, badge, arrangement);
        // What is dark still shows where the badges are.
        const light = 40 + brightness * 215;
        image.data.set([light, light, light, 255], (y * width + x) * 4);
      });
    });
    context.putImageData(image, 0, 0);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
  return canvas;
}

/** Lets the user connect a badge for each part and shows how far it is. `version` is that of the bundled firmware. */
function badgeList(names: readonly string[], version: string): HTMLElement {
  const list = h("div", { className: "badges" });
  let shown = "";
  let states: HTMLElement[] = [];
  const connectButtons = (name: string, at: number): HTMLElement[] => {
    const connectButton = (label: string, by: "bluetooth" | "usb"): HTMLElement => {
      const result = button(label, "", () => void connectPart(by, at));
      result.ariaLabel = `Connect ${name} by ${label}`;
      return result;
    };
    return [
      ...(hasSerial ? [connectButton("USB", "usb")] : []),
      ...(hasBluetooth ? [connectButton("Bluetooth", "bluetooth")] : []),
    ];
  };
  const refresh = (): void => {
    const progress = names.map((_, at) => progressAt(at));
    // The buttons stay as they are while only the progress changes, or they would lose the focus.
    const connected = progress.map((one) => one !== null);
    if (shown !== String(connected)) {
      shown = String(connected);
      states = names.map(() => h("span", { role: "status" }));
      const rows = names.map((name, at) => {
        const next = names[at + 1];
        const canSwap = next !== undefined && (connected[at] || connected[at + 1]);
        return row(
          name,
          h(
            "div",
            { className: "actions" },
            ...(connected[at] ? [button("Disconnect", "quiet", () => leave(at))] : connectButtons(name, at)),
            ...(canSwap ? [button(`Swap with ${next}`, "quiet", () => swap(at, at + 1))] : []),
            states[at] ?? "",
          ),
        );
      });
      const all = connected.filter(Boolean).length > 1;
      list.replaceChildren(...rows, ...(all ? [button("Disconnect all", "quiet", leaveAll)] : []));
    }
    progress.forEach((one, at) => {
      const state = states[at];
      if (state)
        state.textContent =
          one === null
            ? ""
            : one === "reconnecting"
              ? "Reconnecting"
              : describeProgress(one, isNewer(version, versionAt(at)));
    });
  };
  const leave = (at: number): void => {
    if (hasMember(at)) removeBadge(at);
    else disconnect();
  };
  const leaveAll = (): void => {
    removeAll();
    disconnect();
  };
  refresh();
  let wasInPage = false;
  const update = (): void => {
    wasInPage ||= list.isConnected;
    // Something can change before the list is in the page for the first time.
    if (list.isConnected || !wasInPage) refresh();
    else for (const stop of stops) stop();
  };
  const stops = [onRow(update), onConnection(update)];
  return list;
}

function row(label: string, control: HTMLElement): HTMLElement {
  return h("div", { className: "row" }, h("span", {}, label), control);
}

/** Shows the whole clip. */
function minZoom(shown: Clip): number {
  return Math.min(coverZoom(shown), 1);
}

/** At this zoom, the clip is as high as the area of all panels. */
function coverZoom(shown: Clip): number {
  const { width, height } = areaOf(arrangement);
  return (height * shown.width) / (width * shown.height);
}

/** The full width of the clip. On narrow upright badges, that would leave most of them dark. */
function startZoom(shown: Clip): number {
  return arrangement.layout === "Upright" ? Math.max(coverZoom(shown), 1) : 1;
}

function cropControls(shown: Clip, changed: () => void): HTMLElement[] {
  const slider = (label: string, min: number, max: number, value: number, set: (value: number) => void) => {
    const input = h("input", { type: "range", min: String(min), max: String(max), step: "any" });
    input.valueAsNumber = value;
    input.addEventListener("input", () => {
      set(input.valueAsNumber);
      changed();
    });
    return h("label", { className: "row" }, h("span", {}, label), input);
  };
  return [
    // From the whole clip up to a sixth of what fills the panels.
    slider("Size", Math.log(minZoom(shown)), Math.log(6 * startZoom(shown)), Math.log(crop.zoom), (value) => {
      crop.zoom = Math.exp(value);
    }),
    slider("Height", 0, 1, crop.y, (value) => {
      crop.y = value;
    }),
    row(
      "Bright parts",
      choice("Bright parts", ["Light up", "Stay dark"], Number(crop.isInverted), (index) => {
        crop.isInverted = index === 1;
        changed();
      }),
    ),
    h("p", { className: "note" }, "You can also move the picture on the badge itself."),
  ];
}

/** Lets the user move the picture on the display. */
function addDragging(
  { canvas }: Leds,
  signal: AbortSignal,
  whileOpen: (work: () => void) => void,
  changed: () => void,
): void {
  let last: { x: number; y: number } | null = null;
  const move = (event: PointerEvent): void => {
    if (!last || !clip) return;
    const { width, height } = areaOf(arrangement);
    const step = clip.width / (width * crop.zoom);
    const clipPerScreenPixel = (WIDTH * step) / canvas.getBoundingClientRect().width;
    const moved = (from: number, by: number, room: number): number =>
      Math.abs(room) < 1 ? from : Math.min(Math.max(from - (by * clipPerScreenPixel) / room, 0), 1);
    let [right, down] = [event.clientX - last.x, event.clientY - last.y];
    // The display shows an upright badge lying.
    if (arrangement.layout === "Upright") {
      [right, down] = arrangement.top === "left" ? [-down, right] : [down, -right];
    }
    crop.x = moved(crop.x, right, clip.width - width * step);
    crop.y = moved(crop.y, down, clip.height - height * step);
    last = { x: event.clientX, y: event.clientY };
    changed();
  };
  canvas.addEventListener(
    "pointerdown",
    (event) =>
      whileOpen(() => {
        if (!clip) return;
        canvas.setPointerCapture(event.pointerId);
        last = { x: event.clientX, y: event.clientY };
      }),
    { signal },
  );
  canvas.addEventListener("pointermove", (event) => whileOpen(() => move(event)), { signal });
  for (const end of ["pointerup", "pointercancel"] as const) {
    canvas.addEventListener(
      end,
      () => {
        last = null;
      },
      { signal },
    );
  }
}
