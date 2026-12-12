import { expect, test } from "vitest";
import { videoServer } from "../packages/desktop/src/video-stream.mjs";

test("streams bounded, open and suffix video ranges and rejects invalid requests", async () => {
  const data = Buffer.from("0123456789");
  const reads: number[] = [];
  const server = await videoServer(data.length, "video/mp4", async (offset: number) => {
    reads.push(offset);
    return data.subarray(offset, offset + 3);
  });
  const get = (range: string) => fetch(server.uri, { headers: { Range: range } });
  try {
    expect((await fetch(server.uri, { method: "HEAD" })).headers.get("content-length")).toBe("10");
    expect((await fetch(server.uri + "other")).status).toBe(404);
    expect((await get("bytes=10-")).status).toBe(416);
    expect(reads).toEqual([]);
    const part = await get("bytes=2-6");
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe("bytes 2-6/10");
    expect(await part.text()).toBe("23456");
    expect(reads).toEqual([2, 5]);
    expect(await (await get("bytes=-2")).text()).toBe("89");
    expect(await (await get("bytes=7-")).text()).toBe("789");
    expect(await (await fetch(server.uri)).text()).toBe("0123456789");
  } finally { server.close(); }
});
