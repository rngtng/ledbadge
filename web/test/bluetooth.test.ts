import { afterEach, expect, test } from "bun:test";
import { Bluetooth, BluetoothError } from "../src/transports.ts";

/** What Bluefy on iOS offers: errors are bare numbers, and it does not wait for the pairing. */
function offerBluefy({
  refusals = 0,
  reason = 2 as unknown,
  silences = 0,
  choose = async (): Promise<void> => {},
} = {}) {
  const log: string[] = [];
  const answers = Object.assign(new EventTarget(), {
    async stopNotifications() {
      log.push("unsubscribe");
    },
    async startNotifications() {
      log.push("subscribe");
      if (refusals-- > 0) throw reason;
    },
    async writeValueWithoutResponse() {
      throw new Error("A refusal would go unnoticed");
    },
    async writeValueWithResponse() {
      if (silences-- <= 0) answers.dispatchEvent(new Event("characteristicvaluechanged"));
    },
  });
  Object.defineProperty(navigator, "userAgent", { value: "Bluefy/3.9.3", configurable: true });
  const gatt = {
    connected: false,
    async connect() {
      gatt.connected = true;
      return gatt;
    },
    disconnect() {
      log.push("disconnect");
      gatt.connected = false;
    },
    getPrimaryService: async () => ({ getCharacteristic: async () => answers }),
  };
  const device = Object.assign(new EventTarget(), { gatt });
  const requestDevice = async (options: RequestDeviceOptions) => {
    log.push("filters" in options ? "filtered" : "all");
    await choose();
    return device;
  };
  Object.defineProperty(navigator, "bluetooth", { value: { requestDevice }, configurable: true });
  return { log, gatt };
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "bluetooth");
  Reflect.deleteProperty(navigator, "userAgent");
});

const failure = (): Promise<unknown> =>
  Bluetooth.choose(() => {}).then(
    () => null,
    (error: unknown) => error,
  );

test("the link stays open while the user confirms the digits", async () => {
  const { log } = offerBluefy({ refusals: 2 });
  expect(await Bluetooth.choose(() => {})).toBeInstanceOf(Bluetooth);
  expect(log).toEqual(["filtered", "subscribe", "subscribe", "subscribe"]);
});

test("a refusal as an exception counts like a number", async () => {
  offerBluefy({ refusals: 1, reason: new DOMException("refused", "NetworkError") });
  expect(await Bluetooth.choose(() => {})).toBeInstanceOf(Bluetooth);
});

test("success without an answer of the badge is not taken for a connection", async () => {
  const { log } = offerBluefy({ silences: 1 });
  expect(await Bluetooth.choose(() => {})).toBeInstanceOf(Bluetooth);
  expect(log).toEqual(["filtered", "subscribe", "unsubscribe", "subscribe"]);
});

test("nothing is tried again after the badge has gone", async () => {
  const { log, gatt } = offerBluefy({ refusals: 9 });
  setTimeout(() => {
    gatt.connected = false;
  }, 200);
  const error = await failure();
  expect(error).toBeInstanceOf(BluetoothError);
  expect(log.filter((entry) => entry === "subscribe")).toHaveLength(1);
});

test("a failure tells the step and the bare number", async () => {
  offerBluefy({ choose: () => Promise.reject(2) });
  const error = await failure();
  expect(error instanceof BluetoothError && error.details).toMatch(/^choose a device: 2, after/);
});

test("a closed list of devices is no failure", async () => {
  offerBluefy({ choose: () => Promise.reject(new DOMException("cancelled", "NotFoundError")) });
  expect(await Bluetooth.choose(() => {})).toBeNull();
});

test("the list can show all devices", async () => {
  const { log } = offerBluefy();
  await Bluetooth.choose(() => {}, true);
  expect(log[0]).toBe("all");
});
