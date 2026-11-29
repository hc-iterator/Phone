/**
 * 已废弃：身份提示词不再"每步动态求值"，改为**启动快照**（用户 2026-11-21 明确要求）。
 * 现在的测试见 session-identity-snapshot.mjs。这个文件保留只是为了不让旧命令报"文件不存在"。
 */
console.log('已废弃：见 test/session-identity-snapshot.mjs（身份提示词改为启动快照）');
process.exit(0);
