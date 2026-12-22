export function daemonRequest({ url, token }, method, params = {}, expectedHostId) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== "ws:" || endpoint.hostname !== "127.0.0.1" || endpoint.pathname !== "/ws") {
    return Promise.reject(new Error("本机 daemon 地址无效"));
  }
  return new Promise((done, fail) => {
    const socket = new WebSocket(url);
    const timeout = setTimeout(() => finish(undefined, new Error("本机 daemon 无响应")), 15_000);
    function finish(result, error) {
      clearTimeout(timeout);
      if (socket.readyState < 2) socket.close();
      if (error) fail(error);
      else done(result);
    }
    socket.onopen = () => socket.send(JSON.stringify({ id: 0, method: "auth", params: { token, metadataOnly: true, rpc: { min: 1, max: 2 } } }));
    socket.onmessage = ({ data }) => {
      try {
        const reply = JSON.parse(data);
        if (reply.error) finish(undefined, new Error(reply.error));
        else if (reply.id === 0 && expectedHostId && reply.result?.host?.id !== expectedHostId) {
          finish(undefined, new Error("当前个人空间无法访问该文件"));
        } else if (reply.id === 0 && reply.result?.host?.id && method) socket.send(JSON.stringify({ id: 1, method, params }));
        else if (reply.id === (method ? 1 : 0)) finish(reply.result);
      } catch (error) { finish(undefined, error); }
    };
    socket.onerror = socket.onclose = () => finish(undefined, new Error("无法连接本机 daemon"));
  });
}
