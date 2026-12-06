import fs from 'node:fs';

const p = 'C:/Users/Chen/AppData/Roaming/npm/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tool-subagent-control/lib/index.js';
const t = fs.readFileSync(p, 'utf8');

const names = new Set();
const re = /name:\s*["'`]([a-z0-9_-]+)["'`]/gi;
let m;
while ((m = re.exec(t)) !== null) names.add(m[1]);
console.log('注册的 name 候选:', [...names].join(', '));
console.log('直接出现 list-agents 注册写法:', /name:\s*["'`]list-agents["'`]/.test(t));
console.log('出现 list-agents 次数:', t.split('list-agents').length - 1);
