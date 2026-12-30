# How it works

```mermaid
flowchart LR
  A[FunCord] <-->|"Screen, voice, camera: encrypted, direct"| B[FunCord]
  A <-->|"Introductions, sealed with the server's code"| S[Backend]
  S <--> B
```

- **`native/`** is the program: Rust, with [Tauri](https://tauri.app) for the window and a plain page (`native/ui`) for the controls. Shared screens are drawn by the graphics card in native windows of their own, not by the page.
- **`web/`** is the engine for browsers: the same page with WebRTC of the browser instead of the Rust engine. `scripts/site.mjs` puts the site together, and the backend serves it.
- **`android/`** is the Android app, in Kotlin: the same page inside it, and what a page cannot do on a phone: sharing the screen through the video chip, and staying in the room in the background.
- **`server/`** is the backend: one Cloudflare Worker with Durable Objects. It introduces computers, keeps bans and admins, and optionally holds accounts and friends.

## Picture and sound

- The screen is captured with Windows Graphics Capture and encoded once by the graphics card (H.264), plus a lighter copy for viewers on weak lines. Each viewer takes a share of the upload speed.
- **Less delay** keeps 0.02 to 0.3 seconds in store and drops to 1080p on a weak line. **Higher quality** keeps 0.8 to 3 seconds, so lost pieces arrive again before they are shown.
- Voice is Opus, with echo removed. A small filter on the sound thread opens and closes the microphone; noise isolation, when turned on, is a tiny network (GTCRN) that runs in the page and sends nothing anywhere. The computer's sound leaves out the room's voices, and Discord if chosen.
- While in a call or sharing, the processes of FunCord run one step above ordinary programs and its sound threads use the multimedia service of Windows, so a game that takes the whole computer does not break up sound or picture. Otherwise it is a program like any other.
- A stopped capture, encoder, decoder or connection is noticed within seconds and opened again.
- Browsers and the Android app decode with what the device has. The app encodes the phone's screen with its video chip (H.264); a phone without a known chip sends 720p at 30 frames.
- When no direct path appears within four seconds, the encrypted packets pass through the backend, with a daily limit. Only the Windows program can do this; a browser cannot.

## What the backend can see

| | Without an account | With Google sign-in |
| --- | --- | --- |
| Pictures, sound, camera | No: DTLS-SRTP from computer to computer, also when relayed | No |
| The server's code, names of people and rooms | No: sealed with a key made from the code | See below |
| Messages in chats | No: sealed the same way. It knows which account wrote, where and when | Kept until somebody deletes them |
| Private messages between friends | Need an account | Sealed with a key only the two accounts can make, so not readable in storage as such. But the account keys are stored too, so **the owner of the backend could open them** |
| Who is a member of a server | Names and pictures sealed with the code; it knows how many, and who rings whom | The same |
| Name, picture, saved servers | Stored sealed; the key never reaches it | Stored sealed, but the key is stored too so that signing in is enough to bring everything back. **The owner of the backend could open it** |
| E-mail address | Never asked for | Never asked for |
| IP addresses | Seen while connecting, as by any server | The same |

People in one room connect directly, so their computers learn each other's IP address. **The code is the key**: anyone who has it can enter until an admin bans them, so share it like a password. A ban follows the person and the computer; somebody with the code and another computer can come back.

## Releases and updates

- Every release is built from its tag by [GitHub Actions](../.github/workflows/release.yml), not on somebody's computer. To check that a file came from there: `gh attestation verify FunCord-Setup-x.y.z.exe --repo ksa402/FunCord`.
- Installed copies ask `releases/latest` when they open and every three hours. An update is accepted only when signed with the project's own key, so replacing the file on the way is not enough.
- That request is the only contact with GitHub, and carries nothing about you beyond what any download does.
- The public installer and `FunCord.apk` have no backend address built in. The app downloads a new version itself and hands it to Android, which refuses one that is not signed with the same key.
- **A site comes from its backend each time it is opened**, so whoever runs the backend could change it. The installed programs do not have this weakness.

## Diagnostics

Nothing is reported to anybody. There is a local log, `%APPDATA%\app.funcord\log.txt`, with numbers, the Windows version and the graphics card, and without codes and names. **Settings → More** copies it for a bug report.
