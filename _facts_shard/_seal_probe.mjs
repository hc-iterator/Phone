import { openSeal } from "file:///C:/固态盘秘钥/.dsh/profiles/web/node_modules/dsh-our-free-model/src/vault.js";
try {
  const s = openSeal();
  if (!s) { console.log("NO_SEAL"); }
  else {
    const u = new URL(s.base);
    console.log(JSON.stringify({ mode: s.mode, origin: u.origin, path: u.pathname, hasApiKey: !!s.apiKey, hasSigning: !!s.signingSecret }));
  }
} catch (e) { console.log("ERR " + (e?.message ?? e)); }
