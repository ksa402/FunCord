# Run it for yourself and your friends

[بالعربي](self-hosting.ar.md)

Everything here runs under **your** account or on **your** computer. Nothing touches the author's.

## With one press

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/ksa402/FunCord)

1. Press it, sign in to Cloudflare (a free account, no payment card) and to GitHub, and continue with everything as it is. Cloudflare makes a copy of this project in your GitHub account and puts it online. Leave **Protect with Cloudflare Access** off, or nobody could reach it. If it says "You must reinstall the Cloudflare GitHub App", remove **Cloudflare Workers and Pages** at [github.com/settings/installations](https://github.com/settings/installations), press the button again and allow it anew.
2. When it is done it shows an address such as `https://funcord.YOUR-NAME.workers.dev`. **That address is your site**: open it on any device. In the Windows program and the Android app, put it (without `https://`) in the first screen.
3. Make a server and press **Invite**.

The copy does not follow this project by itself. For a newer version, get the new source and use way A below with the same name; servers and accounts stay.

## With commands

You need [Node.js](https://nodejs.org) 22 or later and the source: `git clone https://github.com/ksa402/FunCord`, or **Code → Download ZIP** on the project page.

Choose one way, A or B. Only one of you has to do it; friends install FunCord and paste an invitation.

## A. On your own Cloudflare account

Always on, with a fixed address. The free plan is enough for a group of friends, and no payment card is needed.

1. Make a free account at [cloudflare.com](https://dash.cloudflare.com/sign-up).
2. In the folder `server`:

   ```powershell
   npm install
   npx wrangler login
   npx wrangler deploy
   ```

   The second command opens the browser once for you to allow it. The first time, the third may ask you to choose a name for your `workers.dev` address.
3. It prints an address such as `https://funcord.YOUR-NAME.workers.dev`. Open it with `/health` at the end; it should answer `ok`.
4. Open FunCord, put the address (without `https://`) in the first screen, and continue. The same address opened in a browser is your site, for iPhone, Linux and the rest.
5. Make a server and press **Invite**. The invitation holds the code and your address: `XXXX-XXXX-XXXX-XXXX@funcord.YOUR-NAME.workers.dev`. Friends paste it in their first screen.

After a new release of FunCord, get the new source and run `npx wrangler deploy` again.

**The free limits.** On the Workers Free plan Cloudflare does not charge: past the daily allowance requests fail until 00:00 UTC. Pictures and sound go straight between the computers, so they cost nothing. When two networks allow no direct path, the encrypted packets pass through your backend, with a daily limit that keeps it inside the free plan.

## B. On your own computer

No account at all. It works while your computer is on and this window is open.

```powershell
cd server
npm install
npx wrangler dev --tunnel
```

`--tunnel` opens a temporary public address, `https://….trycloudflare.com`, that leads to your computer, without opening anything in the router. Put that address in FunCord (without `https://`), make a server and send the invitation.

- **The address changes** every time you start it, and invitations change with it. For a fixed one use way A.
- The servers, bans and accounts are kept in `server/.wrangler/state` on your computer.
- If the address is "not found" straight after starting, wait a minute. Some networks do not know `trycloudflare.com` addresses at all; way A is the answer there.
- Do not leave it open when you do not use it: anyone with the address can reach this backend while it runs.

## Google sign-in (optional)

Without it, everything works by name and picture, except friends and usernames. To turn it on for your backend:

1. In the [Google Cloud console](https://console.cloud.google.com/) make a project, then **APIs & Services → Credentials → Create credentials → OAuth client ID → Web application**.
2. Under **Authorized redirect URIs** put `https://YOUR-ADDRESS/signed-in`.
3. Give your backend the client ID. No client secret is needed:

   ```powershell
   npx wrangler secret put GOOGLE_CLIENT_ID
   ```

4. In **Google Auth Platform → Audience**, press **Publish app**, or only the test users you list can sign in.

Accounts, usernames and friends belong to one backend and are not shared with any other. As the owner of a backend with Google sign-in you could technically open the accounts on it, so say so to your friends. See [what the backend can see](how-it-works.md#what-the-backend-can-see).

## Your own edition of the program

Not needed for the ways above. It saves friends the first screen, by building your address in.

```powershell
cd native
$env:FUNCORD_SERVER = "wss://YOUR-ADDRESS"
npx @tauri-apps/cli@2.13.1 build --config '{\"bundle\":{\"createUpdaterArtifacts\":false}}'
```

It needs [Rust](https://rustup.rs) and the Visual Studio C++ build tools. The installer appears in `native/target/release/bundle/nsis`. The program remembers the address, so it keeps it when it later updates itself from the releases of this project.

**If you change the code**, your edition must not update from here, or it would be replaced by this one. Make your own key with `npx @tauri-apps/cli signer generate`, then change `pubkey` and `endpoints` under `plugins.updater` in `native/tauri.conf.json`, and change `identifier` and `productName`.
