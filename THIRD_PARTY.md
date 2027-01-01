# Third-party code

- The daemon uses the MIT-licensed `@deepseek-ai/cordis` and `@deepseek-ai/cosmokit` packages from DeepSeek Harness. Their license notices are included in the daemon packages.

- The standalone macOS daemon includes the Node.js runtime and its LICENSE, node-pty, ripgrep, Koffi and transcribe.cpp with their native libraries and notices. The licenses directory includes notices for QRCode, the Model Context Protocol SDK, Agent Board and relay-wire.

- Interactive forms use the Apache-2.0 licensed A2UI React renderer, web core and Markdown integration, and the MIT-licensed Model Context Protocol TypeScript SDK. Their licenses are included in the Windows desktop package.

- Agent settings interactions, CLI permission mappings, Provider icons, the pinned local dictation model catalog, Android diff review interactions and note formatting, chat math parsing and selection, linked-file launch classification, and Cursor and Antigravity transcript layout mappings are adapted from the Agent Board reference checkout at `626f1ec2`, Copyright (c) 2026 Lovecast Inc., under the MIT license included in `packages/app/AGENT-BOARD-LICENSE`.
- PC dictation uses the MIT-licensed transcribe.cpp bindings and native libraries. The Windows desktop package includes their license files and the Koffi license.
- The dictation filler and spelling algorithms are adapted from the MIT-licensed Agent Board reference at `626f1ec2`. The bundled English spelling filter includes the SCOWL notices in `packages/daemon/src/dictation/dictation-english-words.ts`.
- The daemon's public webpage metadata fetcher and parser, and the chat GitHub reference matcher and GitHub glyph, are adapted from the MIT-licensed Agent Board reference at `626f1ec2`.
- Workspace search uses ripgrep 15.0.0 from `@vscode/ripgrep-universal` 1.18.0. The ripgrep and dependency notices are included under `packages/daemon/licenses/ripgrep`.
- Android code highlighting uses lowlight under the MIT license and highlight.js under the BSD 3-Clause license. Both notices are in `packages/app/licenses`.
- The Windows chat renderer uses KaTeX, Mermaid and DOMPurify. Their notices are included in the Windows desktop package.
- Android chat formulas use MathJax and its TeX SVG font data under Apache-2.0. The license is in `packages/app/licenses/mathjax.txt`.
- Interactive flowcharts use Dagre and Graphlib for layout. Their shared MIT license is in `packages/app/licenses/dagre-graphlib.txt` and the Windows desktop package.
- The Windows session log viewer uses Monaco Editor under the MIT license. Its license and third-party notices are bundled with the viewer.

- The Elixir relay in `relay/` is derived from [Paseo Relay](https://github.com/getpaseo/paseo-relay/tree/74de39d0498525436fababc49868ddebac6f8d2e) under Apache-2.0. AgentBoard2 changes the application, release and environment names, and includes the license in the container.
- The TypeScript crypto, WebSocket relay adapter and protocol tests in `packages/relay-wire/` are derived from [Paseo](https://github.com/getpaseo/paseo/tree/6291549/packages/relay) under Apache-2.0. Protocol identifiers used in framing and key negotiation retain their original values.
- The daemon connection manager in `packages/daemon/src/relay-transport.ts` is adapted from [Paseo](https://github.com/getpaseo/paseo/blob/6291549/packages/server/src/server/relay-transport.ts) under Apache-2.0. AgentBoard2 changes application imports and attaches the transport to its own daemon API.
