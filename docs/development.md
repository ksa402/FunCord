# Build and test

You need Windows 10 or 11, [Rust](https://rustup.rs) with the Visual Studio C++ build tools, and [Node.js](https://nodejs.org) 22 or later.

```powershell
cd native
npx @tauri-apps/cli@2.13.1 build --config '{\"bundle\":{\"createUpdaterArtifacts\":false}}'   # the installer
cargo build --profile fast --features testing,tauri/custom-protocol --bins --examples          # for the tests
```

Run `npm install` in `server` once before the tests.

| Command | What it checks | Needs |
| --- | --- | --- |
| `node test/look.cjs` | The page in a browser without a window, in both languages and many sizes. `SHOTS=dir` saves pictures | Edge |
| `bash test/backend.sh` | The backend on this computer: rooms, admins, relay, stored accounts, sign-in with a pretended Google | |
| `cargo test --lib --features testing` (in `native`) | Codes, keys, sound, connection pieces | |
| `node test/home.cjs`, `profile`, `shares`, `pick`, `ui`, `leave-share` | Real copies of the program, with windows | A graphics card, a backend |
| `node test/room.cjs`, `N=6 ONE=1 node test/many.cjs` | Rooms full of people; `NO_DIRECT=1` forces the relayed path | The same |
| `bash test/tunnel.sh` | The backend at home through a tunnel | Internet |

The tests with real copies need a backend: `FUNCORD_USUAL=wss://YOUR-ADDRESS`. They keep their settings in a temporary folder and leave an installed FunCord alone. `testing` adds a pretended screen, simulated networks and separate profiles, and is never in a release.

## A new release

1. Change `version` in `native/tauri.conf.json` and `native/Cargo.toml`, and add a section to `CHANGELOG.md`.
2. If `server/` changed, deploy the backend first. It must keep working with the previous version of the program.
3. Push, then push a tag: `git tag v3.4.0; git push origin v3.4.0`. The workflow builds, signs and publishes; installed copies find it by themselves.
4. Run **Update check** by hand in Actions: it installs an older copy and waits for it to become the new one.

The update key lives only in the repository's secrets and with the owner. Without it no installed copy accepts an update, so it must be kept safe.
