import { useState, useEffect, useRef } from "react";
import {
  accountRequest,
  AccountError,
  relayEndpointSchema,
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
      .catch(() => fail("无法读取登录信息，请重新登录"));
    const timer = setInterval(() => void refresh(), 15000);
    return () => {
      live = false;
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
  return { session, directory, error, login, logout, request, refresh };
}
