import { connect, webDescription } from "./tapd.mjs";
import { query } from "./query.mjs";

export const transport = {
  name: "tapd-transport",
  inject: ["panel"],
  apply(ctx) {
    let session;
    ctx.provide("tapd:call", async (method, params) => {
      const call = await (session ??= connect(ctx.panel.settings));
      return call(method, params);
    });
    ctx.provide("tapd:description", webDescription);
  },
};

export const defects = {
  name: "tapd-defects",
  inject: ["panel", "tapd:call"],
  apply(ctx) {
    ctx.provide("panel:refresh", () =>
      query(ctx.panel, ctx.get("tapd:call"), new Date(), ctx.get("tapd:description")));
  },
};

export default {
  name: "tapd-host",
  inject: ["panel"],
  async apply(ctx) {
    await ctx.plugin(transport);
    await ctx.plugin(defects);
  },
};
