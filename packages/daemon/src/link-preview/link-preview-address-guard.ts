import { lookup, type LookupAddress } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { networkInterfaces } from "node:os";
import { previewableLinkUrl } from "@agentboard2/protocol";

const privateAddresses = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 3],
] as const) privateAddresses.addSubnet(network, prefix, "ipv4");

for (const [network, prefix] of [
  ["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20],
] as const) privateAddresses.addSubnet(network, prefix, "ipv6");

const globalIpv6 = new BlockList();
globalIpv6.addSubnet("2000::", 3, "ipv6");

export function isBlockedAddress(address: string): boolean {
  const bare = address.split("%")[0];
  const family = isIP(bare);
  if (family === 4) return privateAddresses.check(bare, "ipv4");
  return family !== 6 || !globalIpv6.check(bare, "ipv6") || privateAddresses.check(bare, "ipv6");
}

export function linkPreviewTarget(raw: string, base?: URL): URL | null {
  try {
    const url = previewableLinkUrl(new URL(raw, base).href);
    return url ? new URL(url) : null;
  } catch { return null; }
}

function localAddresses(): BlockList {
  const addresses = new BlockList();
  for (const network of Object.values(networkInterfaces())) {
    for (const host of network ?? []) {
      addresses.addAddress(host.address.split("%")[0], host.family === "IPv4" ? "ipv4" : "ipv6");
    }
  }
  return addresses;
}

/** Validate the entire DNS answer and pass these same addresses to the socket. */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, family: 0, all: true }, (error, addresses: LookupAddress[]) => {
    if (error) { callback(error, ""); return; }
    const local = localAddresses();
    if (!addresses.length || addresses.some(({ address, family }) =>
      isBlockedAddress(address) || local.check(address.split("%")[0], family === 4 ? "ipv4" : "ipv6"))) {
      callback(Object.assign(new Error("Link preview requires a public address"), {
        code: "ERR_LINK_PREVIEW_BLOCKED_ADDRESS",
      }), "");
      return;
    }
    const candidates = options.family && typeof options.family === "number"
      ? addresses.filter(({ family }) => options.family === family) : addresses;
    if (!candidates.length) { callback(new Error("No public address for the requested family"), ""); return; }
    if (options.all) callback(null, candidates);
    else callback(null, candidates[0].address, candidates[0].family);
  });
};
