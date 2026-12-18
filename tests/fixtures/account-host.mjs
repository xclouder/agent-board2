import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { BoardClient } from "@agentboard2/client";
import { accountRequest } from "@agentboard2/protocol";
import { accountServer } from "../../packages/daemon/dist/account-server.js";

export async function enroll(daemon, relay) {
  const proof = randomUUID();
  const service = accountServer({ file: ":memory:", bootstrap: proof, relay });
  const close = () => {
    service.closeAllConnections();
    service.close();
  };
  service.listen(0, "127.0.0.1");
  await once(service, "listening");
  const port = service.address().port;
  const server = "http://127.0.0.1:" + port;
  const client = new BoardClient(daemon.connection.direct);
  try {
    const email = "fixture@example.com",
      password = randomUUID();
    const { token } = await accountRequest(server, "register", {
      email,
      password,
      proof,
      device: "test",
      name: "fixture",
    });
    const call = (op, body = {}) => accountRequest(server, op, body, token);
    await client.connect();
    const { code } = await client.call("account.host", { op: "begin", email, name: "fixture", server, sync: false });
    const { id } = await call("inspect", { code });
    await call("approve", { id, code });
    await client.call("account.host", { op: "finish" });
    const [host] = (await call("directory")).hosts;
    const mediaTicket = async () => (await call("ticket", { id })).ticket;
    const connection = async () => ({
      kind: "relayGroup",
      groupId: "account-v1",
      serverId: id,
      publicKey: host.publicKey,
      url: relay,
      ticket: await mediaTicket(),
    });
    return {
      connection,
      mediaTicket,
      close,
      server,
      port,
      email,
      password,
      loginCode: async () => (await call("login-code")).code,
    };
  } catch (error) {
    close();
    throw error;
  } finally {
    client.close();
  }
}
