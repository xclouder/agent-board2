# AgentBoard2 Relay

This directory contains a standalone Elixir release with the upstream v1/v2 WebSocket relay protocol. AgentBoard2 uses v2 and establishes a protected encrypted channel between the client and the daemon.

## Install with npm

The standalone npm package targets Linux x64 with glibc 2.36 or later. It includes the Erlang runtime. On Debian 12, install the runtime system libraries and install the built tarball with npm.

```sh
sudo apt-get install libstdc++6 libsctp1 openssl ca-certificates
npm install -g ./agentboard2-relay-0.1.3.tgz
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

## Device groups

Set `AGENTBOARD2_RELAY_GROUPS_FILE` to a writable file on durable storage and `AGENTBOARD2_RELAY_GROUPS_CREATE_KEY` to a strong secret of 16–256 bytes to enable the group directory on a standalone Relay. Share the creation key with people who may create groups. Invited members only need their invitation links. For Docker, mount the directory containing the file and export the creation key in the shell.

A daemon saves its own Relay-issued creation authorization after the first successful group creation. Use a unique creation key for each independent Relay deployment. Operators can rotate the creation key to require PCs to reauthorize. Existing groups and their membership credentials remain valid.

```sh
docker run --rm -p 127.0.0.1:4000:4000 \
  -v agentboard2-relay-data:/data \
  -e AGENTBOARD2_RELAY_GROUPS_CREATE_KEY \
  -e AGENTBOARD2_RELAY_GROUPS_FILE=/data/groups.json agentboard2-relay
```

Forward HTTP `POST` and `OPTIONS` on `/groups/v1` through the same TLS reverse proxy as `/ws`. Group authorization trusts the configured Relay. The directory stores host public keys and digests of group tokens and invitations. Connections still establish an end-to-end encrypted channel with the target daemon. Existing single-host pairing also works when the directory is disabled.

Only one Relay process should open the groups file. The group directory is local to one node and is incompatible with the Relay's multi-node configuration. Back up the file to retain memberships across deployments. Online presence is refreshed by hosts and expires after 45 seconds if a host disappears.

## Build from source

```sh
mix local.hex --force
mix local.rebar --force
mix deps.get
mix test
MIX_ENV=prod mix release
```

See [LICENSE](LICENSE) and [upstream attribution](../THIRD_PARTY.md).
