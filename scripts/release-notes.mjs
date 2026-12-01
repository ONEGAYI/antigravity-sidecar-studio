export function buildReleaseNotes({ version, tag, userNotes, zipName, zipBytes, sha256, testSummary }) {
  const mib = (zipBytes / (1024 * 1024)).toFixed(2);
  const changelogSection = userNotes
    ? `### 更新内容 / What's New\n\n${userNotes}\n`
    : `### 更新内容 / What's New\n\n- 发布 Sidecar Studio ${tag} 维护更新。\n- Maintenance release for Sidecar Studio ${tag}.\n`;

  return `${changelogSection}
---

### 离线整合包 / Offline Bundle

附件 \`${zipName}\` 已打包全部纯 JS 离线依赖，支持 Windows / macOS / Linux，解压即用，无需执行 \`npm install\`（本机需安装 Node.js \`>= 20.0.0\`）：

1. 下载 \`${zipName}\` 并解压至 Antigravity 全局插件目录：
   - **Windows**：\`%USERPROFILE%\\.gemini\\config\\plugins\\\`
   - **macOS / Linux**：\`~/.gemini/config/plugins/\`
2. 确认目录层级为 \`.../.gemini/config/plugins/antigravity-sidecar-studio/plugin.json\`（仅一层同名目录）。
3. 打开或重启 Antigravity，在插件管理中确认 \`Sidecar Studio\` 已启用。

> **English**: \`${zipName}\` bundles all pure-JS offline dependencies for Windows / macOS / Linux — extract and use with no \`npm install\` (requires Node.js \`>= 20.0.0\`). Extract into \`%USERPROFILE%\\.gemini\\config\\plugins\\\` (Windows) or \`~/.gemini/config/plugins/\` (macOS / Linux) so that \`.../antigravity-sidecar-studio/plugin.json\` sits at one folder depth, then restart Antigravity and verify \`Sidecar Studio\` is enabled under Plugins.

---

### 校验信息 / Checksums

- **版本 / Version**: \`${version}\` (\`${tag}\`)
- **文件名 / File**: \`${zipName}\`
- **大小 / Size**: \`${mib} MiB\` (\`${zipBytes.toLocaleString('en-US')} bytes\`)
- **SHA-256**: \`${sha256}\`
- **自测结果 / Self-Test**: \`${testSummary}\`
`;
}
