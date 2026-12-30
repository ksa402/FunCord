<div align="center">

<img src="docs/images/icon.png" width="88" alt="">

# FunCord

**Servers and rooms for sharing screens, voice and cameras with friends. Windows, Android and any browser, straight from device to device, encrypted.**

[![Checks](https://github.com/ksa402/FunCord/actions/workflows/ci.yml/badge.svg)](https://github.com/ksa402/FunCord/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ksa402/FunCord)](https://github.com/ksa402/FunCord/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Download](https://github.com/ksa402/FunCord/releases/latest) · [Run it for your friends](docs/self-hosting.md) · [How it works](docs/how-it-works.md) · [العربية](README.ar.md)

<img src="docs/images/room-dark.png" width="820" alt="A room with two shared screens and four people">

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
- **Server admins** give the server its name and picture, put its rooms in order, and can mute for everyone, remove, ban and unban.
- **Friends and usernames** when the backend has Google sign-in turned on. It is optional, and never asks for the e-mail address.
- **Watching only.** There is no code in it that receives mouse or keyboard control.
- **Any device.** The Windows program, an Android app, and a site for iPhone, Mac, Linux and the rest, all in the same rooms. One account can be in from several devices at once.
- Arabic and English; dark grey, black and white.

## How it looks

The program's own interface, with made-up people and screens.

### Servers, rooms and friends

Every server has its rooms, and shows who is in each and who is sharing before you enter. A green dot means a friend is online.

| A server and its rooms | Your friends |
| --- | --- |
| <img src="docs/images/servers.png" width="400" alt="A server with four rooms, the people in them and who is live"> | <img src="docs/images/friends.png" width="400" alt="The list of friends, with one asking to be added"> |

### Sharing a screen

Pick a whole screen or one window, then the quality and the sound. The picture can be as sharp as your screen itself.

<img src="docs/images/picker.png" width="720" alt="Choosing what to share, with quality and sound">

### Two ways to watch

Every viewer chooses, for all screens or just for one:

| Less delay | Higher quality |
| --- | --- |
| Almost live, for games and talking. The picture may soften when the network is weak. | The clearest picture, a second or more late, for films and lessons. |
| <img src="docs/images/share-less-delay.png" width="400" alt="A shared screen with less delay chosen"> | <img src="docs/images/share-higher-quality.png" width="400" alt="A shared screen with higher quality chosen"> |

### Sound and settings

| The arrow beside the microphone | Settings |
| --- | --- |
| <img src="docs/images/sound.png" width="400" alt="Sound devices, volumes, the input level and deafen"> | <img src="docs/images/settings-screens.png" width="400" alt="The settings, open at screens"> |

### Light on the computer

| While sharing a screen | FunCord | Discord |
| --- | --- | --- |
| Memory | **183 MB** | 814 MB |
| Graphics card, video encoder | **22%** | 64% |
| Graphics card, 3D | 4.1% | **2.4%** |
| Processor | 4.3% | **3.3%** |

| Open, not sharing | FunCord |
| --- | --- |
| Memory | 148 MB |
| Graphics card | 0.7% |
| Processor | 1.6% |

Averages over 25 to 47 seconds on one computer (Core i5-10400F, GeForce RTX 3060), with every process of each program counted. FunCord was sending 2560x1440 at a steady 60 frames a second. Discord was measured as it happened to be running, sharing with its own settings, which were not recorded, so this is an indication and not a laboratory test. Delay was not compared.

<img src="docs/images/light.png" width="720" alt="A task manager: Discord 874.6 MB of memory and 50.2% of the graphics card, FunCord's own process 27.9 MB and 0.7%">

The same computer in a task manager, with Discord sharing and FunCord only open. The FunCord row is its own process; Windows lists the parts that draw its window (WebView2) separately, and the tables above include them.

### The black look

<img src="docs/images/room-black.png" width="820" alt="The same room in black">

## Install

1. Download `FunCord-Setup-x.y.z.exe` from the [latest release](https://github.com/ksa402/FunCord/releases/latest). It needs Windows 10 (2004 or later) or 11, 64-bit.
2. The installer has no paid certificate, so Windows may say "unknown publisher": **More info → Run anyway**. [Check where it came from](docs/how-it-works.md#releases-and-updates) first if you wish.
3. The first screen asks for an **invitation** (`XXXX-XXXX-XXXX-XXXX@address`) from a friend, or for the **address** of your own backend.

After that it **updates by itself** from the releases here: it looks when it opens, shows that there is a new version, installs it and opens again. One that comes out while it is open is put in place quietly when you close it. It never does so while you are in a room, and you never run an installer again.

### On other devices

| Device | How | Shares its screen |
| --- | --- | --- |
| Android 8 or later | `FunCord.apk` from the [latest release](https://github.com/ksa402/FunCord/releases/latest). Android asks once to allow installing from your browser | Yes, with its sound from Android 10 |
| iPhone and iPad | Open the address of your backend in Safari, then **Share → Add to Home Screen** | No: Apple gives no browser the screen. Watching, voice and camera work while it is open |
| Linux, Mac, any computer | Open the address of your backend in a browser | Yes |

A browser has no way round when two networks allow no direct path; the Windows program has one.

## Run it for yourself and your friends

You need one small backend that introduces the devices to each other. It never sees a picture or hears a sound, and its address is also your site. The quickest way is one press, in the browser, on your own free Cloudflare account:

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ksa402/FunCord)

Then put the address it gives you into FunCord. The other ways, all free:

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
