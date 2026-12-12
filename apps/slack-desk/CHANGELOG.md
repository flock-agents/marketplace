# Changelog

## 1.5.0-beta.3

- Back to the 1.5.0-beta.1 content. The earlier step back to older content was a mistake and is undone; only the version moves on.

## 1.5.0-beta.2

- Back to the 1.4.6 content: the changes since then are undone, only the version moves on.

## 1.5.0-beta.1

- A kit app now (`assemble: true`). Flock builds each version once and every copy, in every Flock on a host, shares that build. Before, each copy built itself. A copy still gets its own id, name and data when it runs. Installed copies update in place and keep their data, connected accounts and settings.
- The server ships as one bundled file (`bun server/index.js`, built by `app:build`) and answers Flock's kit health at `GET /api/health`. `/health` still answers.
- Needs Flock 0.30.0-beta.2, the first that moves an installed prebuilt copy onto a kit build. An older Flock stays on 1.4.6.
- The build type check covers the server only, not its tests (as other kit apps do). An unused type import is gone.
