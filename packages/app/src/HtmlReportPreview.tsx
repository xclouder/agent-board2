import React, { useEffect, useState } from "react";
import { useWindowDimensions } from "react-native";
import { Buffer } from "buffer";
import type { BoardClient } from "@agentboard2/client";
import { workspaceFileChunks } from "./downloadChatWorkspaceFile";
import { Dialog, ErrorText, Pending } from "./ui";

export function HtmlReportPreview({ client, taskId, path, close }: {
  client?: BoardClient; taskId: string; path: string; close(): void;
}) {
  const { height } = useWindowDimensions();
  const [html, setHtml] = useState<string>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    setError(undefined);
    setHtml(undefined);
    void (async () => {
      if (!client) throw new Error("主机离线");
      const file = { taskId, path };
      const first = await client.call("chat.workspace.download", { ...file, offset: 0 });
      if (!live) return;
      if (first.size > 32 * 1024 * 1024) throw new Error("报告超过 32 MB，请从链接菜单选择用默认应用打开");
      const data = Buffer.alloc(first.size);
      for await (const chunk of workspaceFileChunks(client, file, first, () => live)) {
        const bytes = Buffer.from(chunk.data, "base64");
        if (bytes.length !== chunk.bytes) throw new Error("报告数据不完整");
        data.set(bytes, chunk.offset);
      }
      if (!live) return;
      // Inert parsing prevents the source from loading resources before isolation.
      const template = document.createElement("template");
      template.innerHTML = data.toString("utf8");
      template.content.querySelectorAll("meta, base, script, iframe, object, embed, link").forEach(el => el.remove());
      template.content.querySelectorAll("a,area").forEach(el => {
        if (!el.getAttribute("href")?.startsWith("#")) el.removeAttribute("href");
        el.removeAttribute("xlink:href");
      });
      setHtml(`<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">${template.innerHTML}`);
    })().catch(e => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [client, taskId, path]);

  return <Dialog title="HTML 报告" subtitle={path.split(/[/\\]/u).pop()} close={close} maxWidth={1500} compact>
    {error ? <ErrorText error={error} /> : html ?
      <iframe title="HTML 报告" sandbox="" referrerPolicy="no-referrer" srcDoc={html}
        style={{ width: "100%", height: Math.max(160, height * 0.75), border: 0, background: "white" }} />
      : <Pending label="正在读取报告…" />}
  </Dialog>;
}
