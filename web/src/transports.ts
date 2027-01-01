import type { Transport } from "./protocol.ts";

const none = (): void => {};

/** The step of a `BluetoothError` in which the browser shows its list of devices. */
export const CHOOSING = "choose a device";

/** The ids in firmware/src/usb.rs. */
const USB_IDS = { usbVendorId: 0x0416, usbProductId: 0x5020 };

/** As in ble/src. The base of the UUIDs is random; `n` is 1 for the service, 2 for requests and 3 for answers. */
const uuid = (n: number): string => `9bfc000${n}-ef32-4d55-ae7b-73b33a9f318e`;

/**
 * What failed on the way to a badge, and how. Bluefy on iOS rejects with bare numbers such as 2,
 * whatever the reason is.
 */
export class BluetoothError extends Error {
  /** For a report of the problem. */
  readonly details: string;

  constructor(step: string, reason: unknown, since: number) {
    super("The badge did not connect", { cause: reason });
    const seconds = ((performance.now() - since) / 1000).toFixed(1);
    this.details = `${step}: ${reason instanceof Error ? `${reason.name}, ${reason.message}` : String(reason)}, after ${seconds} s`;
  }
}

/** Long enough to compare the digits and to press the button of the badge. */
const PAIRING_MILLIS = 60_000;
const PAIRING_TICK_MILLIS = 1000;
/** `Command.Hello` with the number 0, which no request of a new `BadgeClient` has. */
const HELLO = Uint8Array.of(2, 0, 0);

/**
 * Bluefy on iOS. Older versions have only `writeValue`,
 * https://github.com/tomquist/hmjs/blob/main/CHANGELOG.md
 */
const isBluefy = (requests: BluetoothRemoteGATTCharacteristic): boolean =>
  /Bluefy/.test(navigator.userAgent) || !("writeValueWithoutResponse" in requests);

/** Writes so that the badge confirms it. Without that, a refusal goes unnoticed. */
function writeConfirmed(
  requests: BluetoothRemoteGATTCharacteristic,
  packet: Uint8Array<ArrayBuffer>,
): Promise<void> {
  const method = requests.writeValueWithResponse ?? requests.writeValue;
  return method.call(requests, packet);
}

/**
 * Chrome waits in `startNotifications` until the system has paired. Bluefy on iOS does not: it
 * reports the refusal at once, or success although the badge refused. So this asks the badge until
 * it answers.
 */
async function waitForPairing(
  gatt: BluetoothRemoteGATTServer,
  requests: BluetoothRemoteGATTCharacteristic,
  answers: BluetoothRemoteGATTCharacteristic,
): Promise<void> {
  let hasAnswered = false;
  let isAsking = false;
  let isPaired = false;
  let failure: unknown = new Error("The badge does not answer");
  const ask = async (): Promise<void> => {
    isAsking = true;
    try {
      // Bluefy may hold a refused subscription for a good one, and only a new one helps.
      if (isPaired) await answers.stopNotifications();
      await answers.startNotifications();
      await writeConfirmed(requests, HELLO);
      isPaired = true;
    } catch (error) {
      failure = error;
    }
    isAsking = false;
  };
  const onAnswer = (): void => {
    hasAnswered = true;
  };
  answers.addEventListener("characteristicvaluechanged", onAnswer);
  const end = performance.now() + PAIRING_MILLIS;
  // Only a change tells that the link is lost, in case the browser does not keep this up to date.
  const wasConnected = gatt.connected;
  try {
    while (!hasAnswered) {
      if ((wasConnected && !gatt.connected) || performance.now() > end) throw failure;
      // A request that is still open may be the one that waits for the user.
      if (!isAsking) void ask();
      await new Promise((resolve) => setTimeout(resolve, PAIRING_TICK_MILLIS));
    }
  } finally {
    answers.removeEventListener("characteristicvaluechanged", onAnswer);
  }
}

/** Null if the user closed the browser's device list. The error is the same when Bluetooth is off or not allowed. */
async function nullIfCancelled<T>(choice: Promise<T>): Promise<T | null> {
  try {
    return await choice;
  } catch (error) {
    if (error instanceof DOMException && error.name === "NotFoundError") return null;
    throw error;
  }
}

/** The badge as a serial port. */
export class Usb implements Transport {
  readonly window = 4;
  onPacket: (packet: Uint8Array) => void = none;
  onClose: () => void = none;
  #port: SerialPort;
  #reader: ReadableStreamDefaultReader<Uint8Array>;
  #writer: WritableStreamDefaultWriter<Uint8Array>;

  private constructor(
    port: SerialPort,
    reader: ReadableStreamDefaultReader<Uint8Array>,
    writer: WritableStreamDefaultWriter<Uint8Array>,
  ) {
    this.#port = port;
    this.#reader = reader;
    this.#writer = writer;
    void this.#receive();
  }

  static async choose(): Promise<Usb | null> {
    const port = await nullIfCancelled(navigator.serial.requestPort({ filters: [USB_IDS] }));
    return port && Usb.#open(port);
  }

  /** Opens a badge that the user chose before, if one is plugged in and not open yet. */
  static async known(): Promise<Usb | null> {
    const ports = await navigator.serial.getPorts();
    const port = ports.find((p) => p.getInfo().usbProductId === USB_IDS.usbProductId && !p.readable);
    return port ? Usb.#open(port) : null;
  }

  static async #open(port: SerialPort): Promise<Usb> {
    // USB has no baud rate, but the browser requires one.
    await port.open({ baudRate: 115200 });
    if (!port.readable || !port.writable) throw new Error("The USB connection could not be opened");
    return new Usb(port, port.readable.getReader(), port.writable.getWriter());
  }

  /** Cuts the incoming bytes into packets until the port closes. */
  async #receive(): Promise<void> {
    let bytes = new Uint8Array();
    try {
      for (;;) {
        const { value, done } = await this.#reader.read();
        if (done) break;
        bytes = Uint8Array.of(...bytes, ...value);
        // The first byte of a packet counts the bytes after it.
        for (let size = (bytes[0] ?? 0) + 1; bytes.length >= size; size = (bytes[0] ?? 0) + 1) {
          this.onPacket(bytes.slice(0, size));
          bytes = bytes.slice(size);
        }
      }
    } catch {
      // The cable was unplugged.
    }
    this.#reader.releaseLock();
    await this.#writer.abort(new Error("The connection was lost")).catch(none);
    this.#writer.releaseLock();
    await this.#port.close().catch(none);
    this.onClose();
  }

  async send(packet: Uint8Array<ArrayBuffer>): Promise<void> {
    await this.#writer.write(packet);
  }

  close(): void {
    // Ends the loop in `#receive`, which closes the port.
    void this.#reader.cancel().catch(none);
  }
}

export class Bluetooth implements Transport {
  readonly window = 4;
  onPacket: (packet: Uint8Array) => void = none;
  onClose: () => void = none;
  #device: BluetoothDevice;
  #requests: BluetoothRemoteGATTCharacteristic;
  /** Web Bluetooth refuses a write while another one is running. */
  #lastWrite: Promise<void> = Promise.resolve();
  /** How often each device was opened. */
  static #openCounts = new WeakMap<BluetoothDevice, number>();
  /** The count when this link was opened. */
  #openCount: number;

  private constructor(
    device: BluetoothDevice,
    requests: BluetoothRemoteGATTCharacteristic,
    answers: BluetoothRemoteGATTCharacteristic,
    openCount: number,
  ) {
    this.#device = device;
    this.#requests = requests;
    this.#openCount = openCount;
    answers.addEventListener("characteristicvaluechanged", () => {
      const { value } = answers;
      if (value) this.onPacket(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
    });
    device.addEventListener("gattserverdisconnected", () => this.onClose(), { once: true });
  }

  /** Calls `onChosen` before it connects, which can take a while with a new badge. */
  static async choose(onChosen: () => void, showsAll = false): Promise<Bluetooth | null> {
    const since = performance.now();
    const optionalServices = [uuid(1)];
    const device = await nullIfCancelled(
      navigator.bluetooth.requestDevice(
        showsAll
          ? { acceptAllDevices: true, optionalServices }
          : { filters: [{ services: [uuid(1)] }], optionalServices },
      ),
    ).catch((error: unknown) => {
      throw new BluetoothError(CHOOSING, error, since);
    });
    if (!device) return null;
    onChosen();
    return Bluetooth.#open(device);
  }

  reopen(): Promise<Bluetooth> {
    return Bluetooth.#open(this.#device);
  }

  static async #open(device: BluetoothDevice): Promise<Bluetooth> {
    if (!device.gatt) throw new Error("This device does not accept connections");
    const openCount = (Bluetooth.#openCounts.get(device) ?? 0) + 1;
    Bluetooth.#openCounts.set(device, openCount);
    const since = performance.now();
    let step = "connect";
    try {
      const server = await device.gatt.connect();
      step = "find the service";
      const service = await server.getPrimaryService(uuid(1));
      const requests = await service.getCharacteristic(uuid(2));
      const answers = await service.getCharacteristic(uuid(3));
      step = "pair";
      // The badge refuses this without encryption. The system then pairs with it.
      if (isBluefy(requests)) await waitForPairing(server, requests, answers);
      else await answers.startNotifications();
      return new Bluetooth(device, requests, answers, openCount);
    } catch (error) {
      // A badge that stays connected cannot be found again. A newer attempt goes on.
      if (Bluetooth.#openCounts.get(device) === openCount) device.gatt.disconnect();
      throw new BluetoothError(step, error, since);
    }
  }

  send(packet: Uint8Array<ArrayBuffer>): Promise<void> {
    const requests = this.#requests;
    const write = this.#lastWrite.then(() =>
      isBluefy(requests) ? writeConfirmed(requests, packet) : requests.writeValueWithoutResponse(packet),
    );
    this.#lastWrite = write.catch(none);
    return write;
  }

  close(): void {
    // The browser has one connection per device. If the device was opened again
    // since, disconnecting here would cut off the newer link.
    if (Bluetooth.#openCounts.get(this.#device) === this.#openCount) this.#device.gatt?.disconnect();
  }
}
