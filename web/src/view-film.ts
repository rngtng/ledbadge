import { type Clip, type Crop, openClip, renderClip, rowWidth } from "./clip.ts";
import { button, choice, h, toast } from "./dom.ts";
import { DITHERINGS, type Dithering, encodeRow, film, setFilm } from "./film.ts";
import type { Leds } from "./leds.ts";
import { HEIGHT, WIDTH } from "./panel.ts";
import { describeError } from "./protocol.ts";
import { FILM } from "./scenes.ts";
import { change, show, state } from "./state.ts";

const OPEN_LABEL = "Open picture, GIF or video";
const MAX_BADGES = 4;
const DEFAULT_CROP: Crop = { zoom: 1, x: 0.5, y: 0.5, isInverted: false };

/** What the film is made from. It is not saved, so after a reload only the finished film is left. */
let clip: Clip | null = null;
let crop = DEFAULT_CROP;
let dithering: Dithering = "Smooth";
/** How many badges side by side show the film, and which of them the display shows. */
let badges = 1;
let place = 0;

/** `panel` is the large display, on which the user can move the picture. */
export function filmView(panel: Leds): HTMLElement {
  dithering = film?.dithering ?? dithering;
  badges = film?.parts.length ?? badges;
  place = film?.place ?? place;
  const settings = h("div", { className: "settings" });

  const showFilm = (): void => {
    // A part of a film makes no sense behind a name.
    if (badges > 1 && state.backdrop === FILM) change({ backdrop: null });
    show(state.backdrop === FILM ? { name: true } : { scene: FILM });
  };

  const makeFilm = (): void => {
    if (!clip) return;
    setFilm({ dithering, parts: encodeRow(renderClip(clip, crop, badges), dithering, clip.pace), place });
    showFilm();
  };

  const setBehindName = (isBehind: boolean): void => {
    if (isBehind !== (state.backdrop === FILM)) change({ backdrop: isBehind ? FILM : null });
    showFilm();
  };

  const setBadges = (count: number): void => {
    badges = count;
    place = Math.min(place, count - 1);
    if (clip) crop.zoom = Math.max(crop.zoom, minZoom(clip));
    makeFilm();
    renderSettings();
    settings.querySelector<HTMLElement>('[aria-label="Badges side by side"] [aria-pressed="true"]')?.focus();
  };

  const setPlace = (next: number): void => {
    if (!film) return;
    place = next;
    setFilm({ ...film, place });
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
      crop = { ...DEFAULT_CROP };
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
        row(
          "Badges side by side",
          choice(
            "Badges side by side",
            Array.from({ length: MAX_BADGES }, (_, i) => String(i + 1)),
            badges - 1,
            (index) => setBadges(index + 1),
          ),
        ),
      );
    }
    if (badges > 1) {
      settings.append(
        row("This badge", choice("This badge", placeNames(badges), place, setPlace)),
        h(
          "p",
          { className: "note" },
          "Every badge gets its own part. Choose the part, connect that badge and wait until it is saved. Then disconnect it and go on with the next one. Once no phone or computer is connected over Bluetooth, the badges find each other and play in step.",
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

/** From left to right, as seen by someone who looks at the badges. */
function placeNames(count: number): string[] {
  if (count === 2) return ["Left", "Right"];
  return Array.from({ length: count }, (_, i) => (i === 0 ? "1, left" : String(i + 1)));
}

function row(label: string, control: HTMLElement): HTMLElement {
  return h("div", { className: "row" }, h("span", {}, label), control);
}

/** Shows the whole clip. */
function minZoom(shown: Clip): number {
  return Math.min((HEIGHT * shown.width) / (rowWidth(badges) * shown.height), 1);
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
    // From the whole clip up to a sixth of its width.
    slider("Size", Math.log(minZoom(shown)), Math.log(6), Math.log(crop.zoom), (value) => {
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
    const width = rowWidth(badges);
    const step = clip.width / (width * crop.zoom);
    const clipPerScreenPixel = (WIDTH * step) / canvas.getBoundingClientRect().width;
    const moved = (from: number, by: number, room: number): number =>
      Math.abs(room) < 1 ? from : Math.min(Math.max(from - (by * clipPerScreenPixel) / room, 0), 1);
    crop.x = moved(crop.x, event.clientX - last.x, clip.width - width * step);
    crop.y = moved(crop.y, event.clientY - last.y, clip.height - HEIGHT * step);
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
