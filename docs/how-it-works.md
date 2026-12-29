# How it works

```mermaid
flowchart LR
  A[FunCord] <-->|"Screen, voice, camera: encrypted, direct"| B[FunCord]
  A <-->|"Introductions, sealed with the server's code"| S[Backend]
  S <--> B
```

- **`native/`** is the program: Rust, with [Tauri](https://tauri.app) for the window and a plain page (`native/ui`) for the controls. Shared screens are drawn by the graphics card in native windows of their own, not by the page.
- **`server/`** is the backend: one Cloudflare Worker with Durable Objects. It introduces computers, keeps bans and admins, and optionally holds accounts and friends.

## Picture and sound

- The screen is captured with Windows Graphics Capture and encoded once by the graphics card (H.264), plus a lighter copy for viewers on weak lines. Each viewer takes a share of the upload speed.
- **Less delay** keeps 0.02 to 0.3 seconds in store and drops to 1080p on a weak line. **Higher quality** keeps 0.8 to 3 seconds, so lost pieces arrive again before they are shown.
- Voice is Opus, with echo and noise removed. The computer's sound leaves out the room's voices, and Discord if chosen.
- A stopped capture, encoder, decoder or connection is noticed within seconds and opened again.
- When no direct path appears within four seconds, the encrypted packets pass through the backend, with a daily limit.

## What the backend can see

| | Without an account | With Google sign-in |
| --- | --- | --- |
| Pictures, sound, camera | No: DTLS-SRTP from computer to computer, also when relayed | No |
| The server's code, names of people and rooms | No: sealed with a key made from the code | See below |
| Name, picture, saved servers | Stored sealed; the key never reaches it | Stored sealed, but the key is stored too so that signing in is enough to bring everything back. **The owner of the backend could open it** |
| E-mail address | Never asked for | Never asked for |
| IP addresses | Seen while connecting, as by any server | The same |

People in one room connect directly, so their computers learn each other's IP address. **The code is the key**: anyone who has it can enter until an admin bans them, so share it like a password. A ban follows the person and the computer; somebody with the code and another computer can come back.

## Releases and updates

- Every release is built from its tag by [GitHub Actions](../.github/workflows/release.yml), not on somebody's computer. To check that a file came from there: `gh attestation verify FunCord-Setup-x.y.z.exe --repo ksa402/FunCord`.
- Installed copies ask `releases/latest` when they open and every three hours. An update is accepted only when signed with the project's own key, so replacing the file on the way is not enough.
- That request is the only contact with GitHub, and carries nothing about you beyond what any download does.
- The public installer has no backend address built in.

## Diagnostics

Nothing is reported to anybody. There is a local log, `%APPDATA%\app.funcord\log.txt`, with numbers, the Windows version and the graphics card, and without codes and names. **Settings → More** copies it for a bug report.
