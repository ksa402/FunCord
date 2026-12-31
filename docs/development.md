# Build and test

You need Windows 10 or 11, [Rust](https://rustup.rs) with the Visual Studio C++ build tools, and [Node.js](https://nodejs.org) 22 or later.

```powershell
cd native
npx @tauri-apps/cli@2.13.1 build --config '{\"bundle\":{\"createUpdaterArtifacts\":false}}'   # the installer
cargo build --profile fast --features testing,tauri/custom-protocol --bins --examples          # for the tests
```

The Android app needs the Android SDK (platform 36) and Java 21. `-Pserver=YOUR-ADDRESS` builds your backend in, so your friends skip the first screen:

```powershell
cd android
.\gradlew assembleDebug
```

Run `npm install` in `server` once before the tests.

| Command | What it checks | Needs |
| --- | --- | --- |
| `node test/look.cjs` | The page in a browser without a window, in both languages and many sizes. `SHOTS=dir` saves pictures | Edge |
| `bash test/backend.sh` | The backend on this computer: rooms, admins, relay, stored accounts, sign-in with a pretended Google | |
| `cargo test --lib --features testing` (in `native`) | Codes, keys, sound, connection pieces | |
| `node test/home.cjs`, `profile`, `shares`, `pick`, `ui`, `zoom`, `leave-share` | Real copies of the program, with windows | A graphics card, a backend |
| `node test/room.cjs`, `N=6 ONE=1 node test/many.cjs` | Rooms full of people; `NO_DIRECT=1` forces the relayed path | The same |
| `node test/web.cjs`, `web-sign.cjs` | The site in browsers without a window, with the Windows program (`NO_APP=1` without it). `SITE=address` tries one that is online | Edge |
| `node test/devices.cjs` | One account on several devices at once, while others share (`NO_APP=1`, `SITE=address` as above) | The same |
| `node test/android.cjs` | The Android app with a browser: watching, sharing, the notification | A phone or emulator on `adb`, and `gradlew assembleDebug` |
| `NEXT=file node test/android-update.cjs` | The Android app fetching and installing a later version of itself | The same, and a second build made with `-Pas=9.9.9` |
| `node scripts/same.mjs` | `wrangler.jsonc` and `server/wrangler.jsonc` agree | |
| `bash test/tunnel.sh` | The backend at home through a tunnel | Internet |

The tests with real copies need a backend: `FUNCORD_USUAL=wss://YOUR-ADDRESS`. They keep their settings in a temporary folder and leave an installed FunCord alone. `testing` adds a pretended screen, simulated networks and separate profiles, and is never in a release.

## A new release

1. Change `version` in `native/tauri.conf.json` and `native/Cargo.toml`, and add a section to `CHANGELOG.md`.
2. If `server/` changed, deploy the backend first. It must keep working with the previous version of the program.
3. Push, then push a tag: `git tag v3.7.3; git push origin v3.7.3`. The workflow builds, signs and publishes; installed copies find it by themselves.
4. Run **Update check** by hand in Actions: it installs an older copy and waits for it to become the new one.

The update key and the Android key live only in the repository's secrets and with the owner. Without them no installed copy accepts an update, so they must be kept safe.
