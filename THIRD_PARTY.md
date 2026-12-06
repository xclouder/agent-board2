# Third-party code

- Agent settings interactions, CLI permission mappings and Provider icons are adapted from the Agent Board reference checkout at `626f1ec2`, Copyright (c) 2026 Lovecast Inc., under the MIT license included in `packages/app/AGENT-BOARD-LICENSE`.

- The Elixir relay in `relay/` is derived from [Paseo Relay](https://github.com/getpaseo/paseo-relay/tree/74de39d0498525436fababc49868ddebac6f8d2e) under Apache-2.0. AgentBoard2 changes the application, release and environment names, and includes the license in the container.
- The TypeScript crypto, WebSocket relay adapter and protocol tests in `packages/relay-wire/` are derived from [Paseo](https://github.com/getpaseo/paseo/tree/6291549/packages/relay) under Apache-2.0. Protocol identifiers used in framing and key negotiation retain their original values.
- The daemon connection manager in `packages/daemon/src/relay-transport.ts` is adapted from [Paseo](https://github.com/getpaseo/paseo/blob/6291549/packages/server/src/server/relay-transport.ts) under Apache-2.0. AgentBoard2 changes application imports and attaches the transport to its own daemon API.
