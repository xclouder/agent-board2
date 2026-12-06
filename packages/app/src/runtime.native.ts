import { Buffer } from "buffer";
import { getRandomValues } from "expo-crypto";

if (typeof globalThis.TextEncoder !== "function") {
  class Utf8Encoder {
    encode(value = ""): Uint8Array {
      return Uint8Array.from(Buffer.from(value, "utf8"));
    }
  }
  Object.defineProperty(globalThis, "TextEncoder", { value: Utf8Encoder, configurable: true });
}

if (typeof globalThis.crypto?.getRandomValues !== "function") {
  const crypto = globalThis.crypto ?? {};
  Object.defineProperty(crypto, "getRandomValues", { value: getRandomValues, configurable: true });
  if (!globalThis.crypto) Object.defineProperty(globalThis, "crypto", { value: crypto, configurable: true });
}
