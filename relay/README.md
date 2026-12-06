# AgentBoard2 Relay

This directory contains a standalone Elixir release with the upstream v1/v2 WebSocket relay protocol. AgentBoard2 uses v2 and establishes a protected encrypted channel between the client and the daemon.

```sh
docker build -t agentboard2-relay .
docker run --rm -p 127.0.0.1:4000:4000 agentboard2-relay
```

Use a TLS reverse proxy with WebSocket upgrade forwarding for remote desktop clients. Start the daemon with `--relay wss://relay.example.com`, then print its pairing JSON with `daemon pair`. For a split service, use `--relay ws://relay.internal:4000 --public-relay wss://relay.example.com`.

The service defaults to `127.0.0.1:4000` outside the container. The container binds to `0.0.0.0:4000`. `AGENTBOARD2_RELAY_HOST` and `AGENTBOARD2_RELAY_PORT` override these values. The [upstream runtime settings](https://github.com/getpaseo/paseo-relay/tree/74de39d0498525436fababc49868ddebac6f8d2e#runtime-contract) use the `AGENTBOARD2_RELAY_` prefix in this build. Health, readiness and metrics are available at `/health`, `/ready` and `/metrics`.

```sh
mix local.hex --force
mix local.rebar --force
mix deps.get
mix test
MIX_ENV=prod mix release
```

See [LICENSE](LICENSE) and [upstream attribution](../THIRD_PARTY.md).
