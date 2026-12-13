# AgentBoard2 Relay

This directory contains a standalone Elixir release with the upstream v1/v2 WebSocket relay protocol. AgentBoard2 uses v2 and establishes a protected encrypted channel between the client and the daemon.

## Install with npm

The standalone npm package targets Linux x64 with glibc 2.36 or later. It includes the Erlang runtime. On Debian 12, install the runtime system libraries and install the built tarball with npm.

```sh
sudo apt-get install libstdc++6 libsctp1 openssl ca-certificates
npm install -g ./agentboard2-relay-0.1.0.tgz
AGENTBOARD2_RELAY_HOST=0.0.0.0 agentboard2-relay
```

The [Relay npm package workflow](https://github.com/xclouder/agent-board2/actions/workflows/relay-npm.yml) builds and tests the tarball. Download it from the run artifacts. After publishing to npm, the install command is `npm install -g agentboard2-relay`. To publish, first authenticate a package owner with npm. The workflow accepts either an npm trusted publisher configured for `relay-npm.yml` or the `NPM_TOKEN` repository secret, and publishes only when dispatched with `publish` enabled.

The npm command starts a standalone node by default. For clustering, set `RELEASE_DISTRIBUTION` and supply your cluster's `RELEASE_COOKIE` explicitly.

## Run with Docker

```sh
docker build -t agentboard2-relay .
docker run --rm -p 127.0.0.1:4000:4000 agentboard2-relay
```

Use a TLS reverse proxy with WebSocket upgrade forwarding for remote clients. Configure the address in the host's AgentBoard2 settings under **Relay**, then share the QR code or pairing link from that tab. For a standalone daemon, start with `--relay wss://relay.example.com` and run `daemon pair --link`. For a split service, use `--relay ws://relay.internal:4000 --public-relay wss://relay.example.com`.

The service defaults to `127.0.0.1:4000` outside the container. The container binds to `0.0.0.0:4000`. `AGENTBOARD2_RELAY_HOST` and `AGENTBOARD2_RELAY_PORT` override these values. The [upstream runtime settings](https://github.com/getpaseo/paseo-relay/tree/74de39d0498525436fababc49868ddebac6f8d2e#runtime-contract) use the `AGENTBOARD2_RELAY_` prefix in this build. Health, readiness and metrics are available at `/health`, `/ready` and `/metrics`.

```sh
mix local.hex --force
mix local.rebar --force
mix deps.get
mix test
MIX_ENV=prod mix release
```

See [LICENSE](LICENSE) and [upstream attribution](../THIRD_PARTY.md).
