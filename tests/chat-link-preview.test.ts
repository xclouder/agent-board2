import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { LookupFunction } from "node:net";
import { lookup } from "node:dns";
import { networkInterfaces } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import { previewableLinkUrl } from "../packages/protocol/src/chat-link-preview.js";
import { guardedLookup, isBlockedAddress } from "../packages/daemon/src/link-preview/link-preview-address-guard.js";
import { fetchLinkPreviewResource } from "../packages/daemon/src/link-preview/link-preview-page-fetch.js";
import { readLinkPreviewMetadata } from "../packages/daemon/src/link-preview/link-preview-page-metadata.js";

vi.mock("node:dns", () => ({ lookup: vi.fn() }));
vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  return { ...os, networkInterfaces: vi.fn(os.networkInterfaces) };
});
afterEach(() => vi.resetAllMocks());

test("rejects internal preview URLs, credentials and non-web schemes", () => {
  expect(previewableLinkUrl("https://docs.example.org/article#part")).toBe("https://docs.example.org/article");
  for (const url of ["http://127.0.0.1", "http://2130706433", "http://[::1]", "http://office.local.",
    "http://printer", "https://private.example.internal", "http://u:p@example.com", "file:///doc"]) {
    expect(previewableLinkUrl(url)).toBeNull();
  }
  for (const address of ["127.0.0.1", "169.254.169.254", "192.168.1.2", "100.100.100.200",
    "fc00::1", "::ffff:192.168.1.2", "64:ff9b::a9fe:a9fe", "2002:7f00:1::1"]) {
    expect(isBlockedAddress(address)).toBe(true);
  }
  expect(isBlockedAddress("93.184.215.14")).toBe(false);
  expect(isBlockedAddress("2606:4700::1111")).toBe(false);
});

test("fails a mixed public/private DNS answer instead of trying the public entry", async () => {
  vi.mocked(lookup).mockImplementationOnce((...args) => {
    const callback = args.at(-1) as (err: null, addresses: { address: string; family: number }[]) => void;
    callback(null, [{ address: "93.184.215.14", family: 4 }, { address: "::ffff:10.0.0.1", family: 6 }]);
    return {} as ReturnType<typeof lookup>;
  });
  const error = await new Promise((resolve) => guardedLookup("public.example", { all: true }, resolve));
  expect(error).toMatchObject({ code: "ERR_LINK_PREVIEW_BLOCKED_ADDRESS" });
  expect(lookup).toHaveBeenCalledWith("public.example", { all: true, family: 0 }, expect.any(Function));
});

test("does not connect to the daemon's own network interfaces through a public hostname", async () => {
  const address = "93.184.215.14";
  vi.mocked(networkInterfaces).mockReturnValueOnce({
    fixture: [{ address, family: "IPv4", internal: false, netmask: "255.255.255.0", mac: "00:00:00:00:00:00", cidr: address + "/24" }],
  });
  vi.mocked(lookup).mockImplementationOnce((...args) => {
    const callback = args.at(-1) as (err: null, addresses: { address: string; family: number }[]) => void;
    callback(null, [{ address, family: 4 }]);
    return {} as ReturnType<typeof lookup>;
  });
  const error = await new Promise((resolve) => guardedLookup("the-daemon.example", { all: true }, resolve));
  expect(error).toMatchObject({ code: "ERR_LINK_PREVIEW_BLOCKED_ADDRESS" });
});

const fixtureLookup: LookupFunction = (_hostname, options, callback) => {
  if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
};

test("reads the HTML head and bounds images while checking each redirect target", async () => {
  const visited: string[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    visited.push(req.url ?? "");
    if (req.url === "/public-redirect") {
      res.writeHead(302, { location: "/metadata" }).end();
    } else if (req.url === "/private-redirect") {
      res.writeHead(302, { location: "http://127.0.0.1:" + (server.address() as { port: number }).port + "/private" }).end();
    } else if (req.url === "/large.png") {
      res.writeHead(200, { "Content-Type": "image/png" }).end(Buffer.alloc(128));
    } else {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end('<html><head><meta property="og:title" content="News &amp; updates"><link rel="icon" href="/icon.png"><meta name="description" content="A summary"><meta property="og:image" content="/cover.png"></head>');
    }
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    const host = "http://public.example:" + (server.address() as { port: number }).port;
    const options = { lookup: fixtureLookup, signal: AbortSignal.timeout(2000), kind: "page" as const,
      mimeTypes: new Set(["text/html"]), maxBytes: 2048 };
    const page = await fetchLinkPreviewResource(host + "/public-redirect", options);
    expect(page?.url.href).toBe(host + "/metadata");
    expect(readLinkPreviewMetadata(page!.body.toString("utf-8"), page!.url)).toMatchObject({
      title: "News & updates", description: "A summary", iconHref: "/icon.png", imageUrl: host + "/cover.png",
    });
    await expect(fetchLinkPreviewResource(host + "/private-redirect", options)).resolves.toBeNull();
    await expect(fetchLinkPreviewResource(host + "/large.png", { ...options, kind: "image",
      mimeTypes: new Set(["image/png"]), maxBytes: 32 })).resolves.toBeNull();
    expect(visited).toEqual(["/public-redirect", "/metadata", "/private-redirect", "/large.png"]);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
  }
});
