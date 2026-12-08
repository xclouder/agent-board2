import { describe, expect, test } from "vitest";
import { advanceReply, displayedReply, receiveReply } from "./chatReplyStream";

describe("reply stream", () => {
  test("keeps showing earlier words during sustained arrivals without resetting their deadlines", () => {
    let reply = displayedReply("");
    for (let at = 0; at <= 480; at += 40) {
      reply = receiveReply(reply, reply.text + "another phrase ", at);
      reply = advanceReply(reply, at, 350);
    }
    expect(reply.shown).toBeGreaterThanOrEqual("another phrase ".length * 4);
    expect(reply.shown).toBeLessThan(reply.text.length);
    expect(advanceReply(reply, 830, 350).shown).toBe(reply.text.length);
  });

  test("lets a final append drain and shows a rewritten revision whole", () => {
    let reply = receiveReply(displayedReply("Result: "), "Result: inter", 40);
    reply = advanceReply(reply, 75, 180);
    expect(reply.text.slice(0, reply.shown)).toBe("Result: ");
    reply = receiveReply(reply, "Result: intermediate answer", 80);
    expect(advanceReply(reply, 260, 180).shown).toBe(reply.text.length);
    expect(receiveReply(reply, "Result: corrected", 100)).toEqual(displayedReply("Result: corrected"));
  });

  test("reveals Chinese without spaces and keeps surrogate pairs together between arrivals", () => {
    const chinese = receiveReply(displayedReply(""), "支持中文逐字显示", 0);
    const midway = advanceReply(chinese, 90, 180);
    expect(midway.text.slice(0, midway.shown)).toBe("支持中文");
    const high = receiveReply(displayedReply(""), "\ud83d", 0);
    const emoji = receiveReply(high, "😀", 120);
    expect(advanceReply(emoji, 181, 180).shown).toBe(0);
    expect(advanceReply(emoji, 300, 180).shown).toBe(2);
  });
});
