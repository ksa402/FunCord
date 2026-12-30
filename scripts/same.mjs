// The two descriptions of the backend must say the same, whatever the paths: node scripts/same.mjs
import { readFileSync } from "node:fs"; import assert from "node:assert";
const read = (p) => { const c = JSON.parse(readFileSync(new URL("../" + p, import.meta.url), "utf8").replace(/^\s*\/\/.*$/gm, "")); delete c.main; delete c.build; delete c.assets; return c; };
assert.deepEqual(read("wrangler.jsonc"), read("server/wrangler.jsonc")); console.log("ok both descriptions of the backend agree");
