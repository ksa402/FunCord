<div align="center">

<img src="docs/images/icon.png" width="88" alt="">

# FunCord

**Servers and rooms for sharing screens, voice and cameras with friends. Windows, straight from computer to computer, encrypted.**

[![Checks](https://github.com/ksa402/FunCord/actions/workflows/ci.yml/badge.svg)](https://github.com/ksa402/FunCord/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ksa402/FunCord)](https://github.com/ksa402/FunCord/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Download](https://github.com/ksa402/FunCord/releases/latest) · [Run it for your friends](docs/self-hosting.md) · [How it works](docs/how-it-works.md) · [العربية](README.ar.md)

<img src="docs/images/room-en.png" width="820" alt="A room with two shared screens and four people">

</div>

> [!WARNING]
> **This is an experimental project**, made by one person to learn and to play with friends. It has no warranty, no support and no independent security review, and any version may change how things work. Do not use it for anything important.

> [!IMPORTANT]
> **There is no public service behind it.** The download here is connected to nobody's server or account, including the author's. You use the address of a friend who runs a backend, or [run your own for free](docs/self-hosting.md) in a few minutes.

## What it does

- **Several screens at once**, up to the screen's own resolution at 60 frames, or 120. Click one to enlarge it, twice for the whole screen.
- **Servers with rooms.** Click a room or drag yourself into it; admins make the rooms and can carry people between them.
- **Voice and camera**, with a volume for every person, for every shared screen, and for everything at once. Deafen with one press.
- **The sound of the computer** without the voices of the room, and without Discord if you like.
- **Less delay or higher quality**: every viewer chooses, for everybody or for one screen.
- **Server admins** can mute for everyone, remove, ban and unban.
- **Friends and usernames** when the backend has Google sign-in turned on. It is optional, and never asks for the e-mail address.
- **Watching only.** There is no code in it that receives mouse or keyboard control.
- Arabic and English; dark grey, black and white.

<img src="docs/images/friends-en.png" width="560" alt="Friends in the light look">

## Install

1. Download `FunCord-Setup-x.y.z.exe` from the [latest release](https://github.com/ksa402/FunCord/releases/latest). It needs Windows 10 (2004 or later) or 11, 64-bit.
2. The installer has no paid certificate, so Windows may say "unknown publisher": **More info → Run anyway**. [Check where it came from](docs/how-it-works.md#releases-and-updates) first if you wish.
3. The first screen asks for an **invitation** (`XXXX-XXXX-XXXX-XXXX@address`) from a friend, or for the **address** of your own backend.

After that it **updates by itself** from the releases here: it looks when it opens, shows that there is a new version, installs it and opens again. It never does so while you are in a room.

## Run it for yourself and your friends

You need one small backend that introduces the computers to each other. It never sees a picture or hears a sound. Two ways, both free:

| | Where it runs | You need |
| --- | --- | --- |
| **[Your own Cloudflare account](docs/self-hosting.md#a-on-your-own-cloudflare-account)** (better) | Always on, fixed address | A free account |
| **[Your own computer](docs/self-hosting.md#b-on-your-own-computer)** | While your computer is on | No account at all |

```powershell
git clone https://github.com/ksa402/FunCord
cd FunCord/server
npm install
npx wrangler login
npx wrangler deploy
```

Put the address it prints into FunCord, make a server, and send friends the invitation. They paste it and are in.

## More

- [Self-hosting](docs/self-hosting.md), also for [your own edition of the program](docs/self-hosting.md#your-own-edition-of-the-program)
- [How it works, and what the backend can see](docs/how-it-works.md)
- [Build and test](docs/development.md) · [Changes](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

[MIT](LICENSE). Parts by others: [THIRD-PARTY.md](THIRD-PARTY.md). Not connected with Discord, Google or Cloudflare.
