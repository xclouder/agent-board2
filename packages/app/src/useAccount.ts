import { useState, useEffect, useRef } from "react";
import {
  accountRequest,
  AccountError,
  relayEndpointSchema,
  personalWorkspace,
  type AccountDirectory,
  type AccountInfo,
  type AccountLogin,
} from "@agentboard2/protocol";
import { accountStorage } from "./connectionStorage";

type Session = { server: string; token: string; relay: string };
export async function discover(server: string) {
  const info = await accountRequest<AccountInfo>(server, "info");
  if (info.service !== "agentboard2" || !["open", "closed", "invite", "bootstrap"].includes(info.registration))
    throw Error("该地址未提供 AgentBoard2 账号服务");
  relayEndpointSchema.parse(info.relay);
  if (!info.relay.startsWith("wss://") && !/^ws:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(info.relay))
    throw Error("请使用安全的 Relay 地址");
  return info;
}
export function useAccount() {
  const [ready, setReady] = useState(false);
  const [session, setSession] = useState<Session>();
  const [directory, setDirectory] = useState<AccountDirectory>();
  const [error, fail] = useState("");
  const active = useRef<Session | undefined>(undefined);
  const epoch = useRef(0);
  function clear() {
    active.current = undefined;
    setSession(undefined);
    setDirectory(undefined);
    epoch.current++;
    return accountStorage(null);
  }
  async function refresh(s = active.current) {
    if (!s) return;
    const seq = ++epoch.current;
    try {
      const data = await accountRequest<AccountDirectory>(s.server, "directory", {}, s.token);
      if (active.current === s && seq === epoch.current) {
        if (
          !personalWorkspace.safeParse(data.workspace).success ||
          data.workspace.email !== data.email ||
          !Array.isArray(data.organizations)
        )
          throw Error("请升级账号服务器以使用个人空间");
        if (data.relay && data.relay !== s.relay) {
          const next = { ...s, relay: relayEndpointSchema.parse(data.relay) };
          active.current = next;
          setSession(next);
        }
        setDirectory(data);
        fail("");
      }
    } catch (e) {
      if (active.current !== s || seq !== epoch.current) return;
      if (e instanceof AccountError && e.status === 401) await clear();
      fail(e instanceof Error ? e.message : "账号服务不可用");
    }
  }
  useEffect(() => {
    let live = true;
    void accountStorage()
      .then((value) => {
        if (!live || !value || active.current) return;
        const saved: Session = JSON.parse(value);
        active.current = saved;
        setSession(saved);
        void refresh(saved);
      })
      .catch(() => fail("无法读取登录信息，请重新登录"))
      .finally(() => {
        if (live) setReady(true);
      });
    const storage = (event: StorageEvent) => {
      if (event.key === "agentboard2.account") window.location.reload();
    };
    if (typeof document !== "undefined") window.addEventListener("storage", storage);
    const timer = setInterval(() => void refresh(), 15000);
    return () => {
      live = false;
      if (typeof document !== "undefined") window.removeEventListener("storage", storage);
      clearInterval(timer);
    };
  }, []);
  async function login(server: string, relay: string, result: AccountLogin) {
    const s = { server, relay, token: result.token };
    active.current = s;
    setSession(s);
    setDirectory(undefined);
    const saved = await accountStorage(JSON.stringify(s)).catch(() => null);
    await refresh(s);
    return !!saved;
  }
  async function request<T = unknown>(action: string, body: unknown = {}) {
    if (!session) throw Error("请先登录");
    return accountRequest<T>(session.server, action, body, session.token);
  }
  async function logout() {
    const pending = request("logout");
    await clear();
    fail("");
    await pending.catch(() => fail("本机已退出，服务器暂不可用，请从其他登录设备撤销该会话"));
  }
  return { ready, session, directory, error, login, logout, request, refresh };
}
