import { readFileSync } from "node:fs";
const p = "C:/固态盘秘钥/.dsh/cordis.patch.yml";
const text = readFileSync(p, "utf8");
let yaml;
try { yaml = await import("yaml"); } catch (e) { console.log("NO_YAML_LIB " + e.message); process.exit(0); }
const doc = yaml.parse(text);
console.log("顶层类型=" + (Array.isArray(doc) ? "array" : typeof doc) + " 元素数=" + (Array.isArray(doc) ? doc.length : "-"));
const last = Array.isArray(doc) ? doc[doc.length - 1] : null;
console.log("末项=" + JSON.stringify(last));
