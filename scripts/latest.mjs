// Writes latest.json, the file every installed copy asks for: node scripts/latest.mjs <installer> <owner/repo> <out>
import fs from "node:fs"; import path from "node:path";
const [installer, repo, out] = process.argv.slice(2), root = path.join(import.meta.dirname, "..");
const { version } = JSON.parse(fs.readFileSync(path.join(root, "native/tauri.conf.json"), "utf8"));
const notes = fs.readFileSync(path.join(root, "CHANGELOG.md"), "utf8").split(/^## /m).find((s) => s.startsWith(version + "\n"))?.slice(version.length).trim();
if (!notes) throw new Error(`CHANGELOG.md says nothing about ${version}`);
const signature = fs.readFileSync(installer + ".sig", "utf8").trim(), url = `https://github.com/${repo}/releases/download/v${version}/${path.basename(installer)}`;
fs.writeFileSync(out, JSON.stringify({ version, notes, pub_date: new Date().toISOString(), platforms: { "windows-x86_64": { signature, url } } }, null, 2));
fs.writeFileSync(path.join(path.dirname(out), "notes.md"), notes + `\n\n---\n\n**Download:** \`${path.basename(installer)}\` (Windows 10 2004 or later, 64-bit). It is not signed with a paid certificate, so Windows may say "unknown publisher": **More info → Run anyway**.\n\nExperimental project, no warranty. The public installer has no backend built in: use a friend's invitation, or [run your own](https://github.com/${repo}/blob/main/docs/self-hosting.md) ([بالعربي](https://github.com/${repo}/blob/main/docs/self-hosting.ar.md)).\n`);
