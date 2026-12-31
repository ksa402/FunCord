# Changelog

## 3.7.3

- **All room sounds and call ringtones are now included in every release.** Room events (join, leave, move, mute, deafen, camera, screen share, messages) and incoming/outgoing call ringtones now ship directly with the Windows installer, Android app, and web site, and work immediately after updating.
- **A real ringtone for calls.** An incoming call and a call you are making each play their own looping ring until answered or ended.

## 3.7.2

- **The room sounds now play on Windows.** They were silent there: Windows would not let the program begin a sound on its own, only the live voice, so a join, a mute or a share — which start by themselves, not by a click — made no sound. Now they all play.
- **The right mute and deafen sounds.** The microphone plays the mute and unmute sounds, not the short push-to-talk clicks, and closing or opening the ears and microphone together now has its own sound.
- **Every event sounds for the one who does it, too** — your own coming in, your microphone, your camera, your screen — the way everyone else in the room already hears it.

The sounds play from files placed in the program; the download here ships without them.

## 3.7.1

- **Every one of your own devices in a room hears and speaks.** Two devices signed in to one account are no longer silenced to each other, and a sound a phone had stopped comes back by itself.
- **The rooms and the people stay in view.** The bar of servers and rooms, and the row of people, no longer leave on their own — only by their own buttons, or by two switches in the settings, both off, that fold them away while you watch a shared screen.
- **Short sounds for what happens in a room:** someone joining or leaving, a microphone, a shared screen, a camera, a message, and the people watching your own screen. All on by default; the settings turn them all off or on at once, or silence any single one.
- Shorter wording under "Take private messages", no longer over its switch.

The sounds play from files placed in the program; the download here ships without them.

## 3.7.0

- **Members.** Every server lists everybody who joined it: in a room, with the program open, or away. An admin can take somebody off the list.
- **Profiles.** The right mouse button, or a held finger, on anybody's picture opens their profile: the picture, name and username, with calling, adding as a friend, and writing.
- **Private calls** to one friend or member. It rings only where the program is open. Somebody already in a call stays in it and sees a small card, without a sound unless they turn that on. Calls can be turned off in the settings.
- **Private messages between friends**, sealed and kept like the chats. They can be turned off, except for the people one has written to oneself.
- **Chat:** hold a message on a phone to copy or delete it. Your messages and those of others stand on opposite sides, and the settings choose which.
- **Input sensitivity.** The microphone opens when you speak and closes when you don't, by itself, or at a level you set on a live bar.
- **Noise isolation and voice effects**, both off until you turn them on. They run on your own device, nothing to install.
- **The room's buttons have a row of their own** below the people, so they never cover a shared screen. They leave as soon as the mouse does, and come in three sizes.
- **Smooth beside a heavy game.** During a call or a shared screen Windows gives FunCord's short work its turn before other programs, and nothing in its window moves while something else is in front.
- The microphone is on in every room you enter, unless you turn that off again in the settings.
- Pressing beside a field, a list or a switch no longer opens or turns it.

A backend of your own needs the new version for members, calls and private messages: deploy it again, see [Your own backend](docs/self-hosting.md).

## 3.6.0

- **Chat.** Every server has chats of its own, for text alone, and every room has one too. Everyone in the server can write in all of them, inside a room or not. Admins add as many as they like. Messages stay for good on your backend, sealed with the server's code, and a dot shows what you have not read.
- **Every room says how long it has been in use**, from the moment somebody comes in until the last one leaves.
- **Cameras go up beside the shared screens** from the start. Settings, Voice and camera, puts them below again, and so do the options of one person.
- **A second device of the same account comes in with its microphone and sound on.** Before, it was silenced at first.
- **On phones, windows come up from the bottom** or take the whole screen, and the settings have names under their pictures. Holding the microphone or the camera button opens its options; on a computer the right mouse button does.
- **The Android app updates itself**: it downloads the new version and hands it to Android to install.
- **Battery**, a new page in the settings of the Android app: it keeps the phone from ending a call in the background, with the steps for Huawei, Honor, Xiaomi, Samsung, Oppo, Realme, OnePlus, Vivo and the rest.

A backend of your own needs the new version for chats and times: deploy it again, see [Your own backend](docs/self-hosting.md).

## 3.5.1

- **One account on several devices**: a shared screen now shows on all of them at once, in the program, the browser and on Android. Before, the one that came last took the picture away from the others.
- **The share window opens at once** and at its full size, with screens and programs apart. The small pictures come one by one, and no slow program holds up the others.
- **A code or an invitation leads into the server**, and not straight into a call. One speaks only after pressing a room.
- A server is never listed twice for an account that is used on several devices.
- On a phone, long names no longer push the list off the side of the screen, and nothing but black is round a picture on the full screen.
- **Ctrl and the mouse wheel** over a shared screen bring you closer to the spot under the mouse, inside that screen's own box, and back again. It works beside other screens, enlarged and on the full screen.
- The mouse wheel over any volume turns it, and a double click brings back 100%.
- The room's buttons come only when the mouse is near their place, and leave 3 seconds after it. The setting for this is gone.
- On the full screen the buttons at the top, which hide the rooms and the people, are there too.
- The buttons that bring back a closed screen are always in the same place, just over the room's buttons.

## 3.5.0

FunCord on phones and in the browser.

- **A site** on every backend: open its address on an iPhone, Linux, a Mac or anything with a browser, sign in or join by an invitation, and talk, watch and share with people on the Windows program. On a phone it can be added to the home screen.
- **An Android app** (`FunCord.apk`): the same look, sharing the phone's screen and its sound, and staying in the room while another app is open.
- **One account on several devices at once**, in the same room or in different ones. Everyone sees which device is which; the second one in a room starts silent so that nothing echoes.
- **A backend with one press**: Deploy to Cloudflare, without a command line.
- The share window fits every window size. Names of windows are no longer cut off, and the list scrolls while the options and buttons stay in place.
- The owner makes anyone in the server an admin from "Manage server", also people in another room or only online.
- Admins give the server a picture, change it or remove it. It is sealed like everything else.
- Admins drag the rooms of a server into the order they like.
- People are carried to another room by their picture too, not only by their name.
- The names of the server and the room no longer run into each other in the title.
- "Higher quality" chosen for one screen lasts until you leave the server; then the choice in the settings counts again (less delay, unless you change it).
- Deafen closes the microphone too, and the next press brings both back as they were.
- The camera shows at once that it is opening, can be called off, and never starts with an old frozen picture.
- An update found while the program is open is put in place quietly when you close it.
- "How do I set up a backend" opens the guide in the language the program is shown in.

## 3.4.0

The first public release.

- **Servers with rooms.** A server holds one or more rooms, and friends may sit in different ones. Click a room to enter it, or drag yourself there. Admins make, rename and remove rooms, and carry people from one to another.
- **Sound beside the microphone.** The small arrow opens the devices, the microphone's volume and level, one volume for everything you hear, and Deafen.
- **Camera beside its button.** Choose the camera and look at yourself before anybody else does.
- **Updates by itself.** A new release on GitHub is found when the program opens, downloaded, checked against the project's signing key and installed. Nobody is interrupted inside a room.
- **Belongs to nobody.** The public installer has no backend built in. The first screen asks for a friend's invitation or for the address of your own backend.
- Admins can mute somebody for everyone and rename the server for everyone, besides removing and banning.
- The window works from the full screen down to a third of it: what does not fit moves into a menu.
- The program was called Shoof before. Installing this one replaces it and keeps the account, the servers and the settings.
