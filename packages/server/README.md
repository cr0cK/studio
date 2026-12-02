# @studio/server

The studio server (LIV): `startStudio` takes the lock of the checkout, serves the page and the agent API on
`127.0.0.1`, and writes `design/.studio/session.json`; `runMcp` is `studio mcp` (the MCP server and Claude Code
channel the art director talks to); `runInbox` is `studio inbox`.

- Safety (LIV §2): a session cookie named `studio_<port>`, a `Host` and `Origin` check, a bearer token for the agent.
- Events are kept in `design/.studio/events.jsonl`, acknowledgements in `acks.jsonl`, the chat in `chat.jsonl`.
- Node's `http`, no framework.
