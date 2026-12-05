# Sidecar Studio 隐式不变量、形式化证明与属性测试报告

本文档记录 `property_test_invariants` 分支中：
1. 将历史版本（`v1.0.0` – `v1.5.8`）所有已修复缺陷转化为随机化属性测试（Property-Based Tests）的映射矩阵；
2. 对系统核心隐式不变量（Implicit Invariants）的形式化证明；
3. 形式化审查与随机化测试中发现并修复的 10 个反例（Counterexamples, CE1–CE10）；
4. 热点路径百倍级性能优化的实测基准数据。

---

## 1. 历史缺陷 → 属性测试映射矩阵

| 版本 | 历史缺陷 / 修复 | 核心不变量 | 属性测试位置 |
| :--- | :--- | :--- | :--- |
| `v1.0.0` | 路径越界、符号链接逃逸、前缀碰撞 | `isUnderRoot` 前缀边界严格性与 `SecurityManager` 根封闭性 | `prop-security-and-paths.mjs` |
| `v1.1.0` | 超长对话轨迹解析与增量同步 | `parseJsonlLines` 增量切分同态性与 `readFullTranscriptStep` 差分一致性 | `prop-transcript-and-workspace.mjs` |
| `v1.2.0` | `/api/file/save-as` 文件名校验与 Base64 校验 | `validateSaveAsFileName` 拦截 Windows 保留设备名/分隔符；`decodeBase64Payload` 字节往返 | `prop-security-and-paths.mjs` |
| `v1.3.0` | 沙箱 iframe 拦截 `window.confirm` | 静态扫描 `public/**/*.js` 零 `window.confirm/alert/prompt` 调用 | `prop-markdown-and-frontend.mjs` |
| `v1.4.0` | 自更新 ZIP 安全解压与 Semver 比较 | `extractZipSafely` 拦截 Zip-Slip/Symlink/CRC/Zip Bomb；`compareSemver` 严格弱序 | `prop-updater-and-prefs.mjs` |
| `v1.4.1` | `sidecar://` 深链 `%20`/`#` 解码错误 | `parseDeepLinkFileParam` 保留普通路径字面 `%20`/`#`，仅剥离 `#L\d+` | `prop-markdown-and-frontend.mjs` |
| `v1.5.0` | HTTP Byte-Range 流式解析与 UI 偏好 | `parseByteRange` 满足 RFC 9110 分区边界；`normalizeStoredUiPrefs` 幂等且防原型污染 | `prop-security-and-paths.mjs`, `prop-updater-and-prefs.mjs` |
| `v1.5.1` | 光学棱镜浮层动画防竞态 | `WSPrismMotion` 状态机在 `openOverlay` 后永不触发旧 `onDone` | `prop-markdown-and-frontend.mjs` |
| `v1.5.2` | 离线依赖路由遍历与路径脱敏 | `createDynamicVendorDirHandler` 拒绝 `..`/`\`/`%2e%2e`/`\0`；`inspectVendorAssets` 仅返回 `/vendor/...` | `prop-security-and-paths.mjs` |
| `v1.5.3` | 本地打开防 Shell 注入 | `assertSafeLocalOpenTarget` 与 `buildLocalOpenCommand` 参数化无 Shell 拼接 | `prop-security-and-paths.mjs` |
| `v1.5.4` | 跨对话 `brain` 与外部只读预览权限边界 | `classifyAccessScope` 权限单调性；LRU 上限 32；宿主锁根禁止外部预览 | `prop-security-and-paths.mjs` |
| `v1.5.5` | 中英双语词典对称性与回退 | `zh-CN` 与 `en` 词条键集合双射且 `{placeholder}` 集合完全一致 | `prop-markdown-and-frontend.mjs` |
| `v1.5.6` | UI 偏好严格白名单与越界校验 | `validateUiPrefsPatch` 拒绝未知键、`mdFontSize ∉ [12,24] ∩ ℤ` 与非布尔值 | `prop-updater-and-prefs.mjs` |
| `v1.5.7` | Markdown KaTeX 无损词法与 XSS 隔离 | `join(token.raw) === src`；货币/代码不误触；DOMPurify+KaTeX 零脚本与 `on*` 属性 | `prop-markdown-and-frontend.mjs` |
| `v1.5.8` | 展开态顶栏层叠上下文回归与目录定位 | `compact-chrome.css` 展开态 `transform: none` 且无常驻 `will-change` | `prop-markdown-and-frontend.mjs` |

---

## 2. 隐式不变量的形式化证明

### 定理 1（`compareSemver` 严格弱序性）
令版本字符串集合 $V = V_{\text{sem}} \sqcup V_{\text{other}}$，其中 $V_{\text{sem}}$ 为满足 `parseSemver` 的规范语义版本，$V_{\text{other}}$ 为其余字符串。定义比较函数 $\text{cmp}(a, b) \in \{-1, 0, 1\}$：
1. 若 $a, b \in V_{\text{sem}}$：按 $(\text{major}, \text{minor}, \text{patch}, \text{prerelease})$ 字典序比较，其中纯数字 pre-release 段按 `BigInt` 整数值比较，无 pre-release 高于有 pre-release，数字段低于非数字段；
2. 若 $a \in V_{\text{sem}}, b \in V_{\text{other}}$，则 $\text{cmp}(a, b) = 1$；对称地 $\text{cmp}(b, a) = -1$；
3. 若 $a, b \in V_{\text{other}}$，按规范化字符串 `normalizeVersion` 字典序比较。

**证明**：$V_{\text{sem}}$ 上的顺序由有限长度元组与 `BigInt`/UTF-16 字典序复合而成，天然满足反自反、反对称与传递性。$V_{\text{other}}$ 上的字典序亦为全序。通过将 $V_{\text{sem}}$ 严格置于 $V_{\text{other}}$ 之上（序和 $V_{\text{other}} \oplus V_{\text{sem}}$），任意三元组 $(a, b, c) \in V^3$ 均满足传递性 $\text{cmp}(a,b) \ge 0 \land \text{cmp}(b,c) \ge 0 \implies \text{cmp}(a,c) \ge 0$。$\blacksquare$

### 定理 2（RFC 9110 单区间 `parseByteRange` 安全性）
对任意文件长度 $S \in \mathbb{N}$ 与任意请求头 $h$：
- 若 $S = 0$ 或 $h$ 含多区间逗号，必返回 `{ ok: false }`（HTTP 416）。
- 若返回 `{ ok: true, start, end }`，必有 $S > 0$，且 $0 \le \text{start} \le \text{end} < S$，响应长度 $L = \text{end} - \text{start} + 1 \in [1, S]$。

**证明**：对后缀形式 `bytes=-k`，校验 $k \in \mathbb{Z}^+$（`isSafeInteger(k) && k > 0`），令 $\text{start} = \max(0, S - k) \ge 0$、$\text{end} = S - 1 < S$，由 $k \ge 1$ 且 $S \ge 1$ 得 $\text{start} \le S - 1 = \text{end}$。对前闭形式 `bytes=a-[b]`，显式校验 `start >= 0 && start < S && start <= end` 且 `end = min(b, S-1) < S`。$\blacksquare$

### 定理 3（`parseJsonlLines` 增量切分同态性）
设完整 UTF-8 日志字节流为 $B = B_1 \mathbin{\Vert} B_2 \mathbin{\Vert} \cdots \mathbin{\Vert} B_k$（以 `\n` 结尾）。以增量偏移量 $o_0 = 0$ 逐片调用 `(objs_i, o_i) = parseJsonlLines(B[o_{i-1}..e_i], o_{i-1})` 直至 $o_m = |B|$，则 $\text{concat}_i(\text{objs}_i) = \text{parseJsonlLines}(B, 0).\text{objs}$。

**证明**：每个完整行（以 `0x0a` 结束）在首次落入当前切片 $[o_{i-1}, e_i)$ 时被精确解析一次，且无论其为合法 Plain Object、非对象 JSON（数组/原始值）、空行还是损坏行，只要 `hasNl` 为真即推进 `nextOffset` 越过该 `0x0a`；若行跨切片边界（未见 `0x0a`），`consumedBytes` 停留在上一完整行末尾，从而保证下一切片从该行首字节完整重读。$\blacksquare$

### 定理 4（Markdown 词法器字节无损性）
对任意输入源码 $S$，`WSMarkdownMath` 扩展的 `engine.lexer(S)` 输出 token 序列 $T_1, \dots, T_n$ 满足 $\bigoplus_{i=1}^n T_i.\text{raw} = S$。

**证明**：新增的 `mathBlock` 与 `mathInline` tokenizer 均严格返回源码前缀切片 `src.slice(0, end + ...)` 作为 `raw`，不修改或丢弃任何空白、BOM 或换行字符；Marked 内核将其与其余内建/块级 token 拼接，故总拼接恒等于 $S$。$\blacksquare$

### 定理 5（工作区路径隔离与非存在路径祖先解析）
在 `SecurityManager.assertAllowedPath(p, opts)` 中：
- 当目标已存在时，使用 `realpathSync(p)` 消除全部符号链接/NTFS Junction 后检验 `isUnderRoot(real, root)`；
- 当 `mustExist: false` 且目标不存在时，`resolveWithExistingAncestor(p)` 沿父链向上定位最近存在祖先 $A$ 并拼接其余下相对段 $R$ 得 $\text{real}(A) \mathbin{\Vert} R$，再检验归属与跨对话隔离。

**证明**：若路径中任何已存在的中间目录是逃逸工作区的符号链接/Junction，则它必位于或先于 $A$，因此 $\text{real}(A)$ 已处于工作区外，从而 $\text{real}(A) \mathbin{\Vert} R$ 必然被 `isUnderRoot` 拒绝。$\blacksquare$

---

## 3. 已发现并修复的反例清单（CE1–CE10）

| 编号 | 模块 | 违反的不变量 | 最小反例 | 根因与最小修复 |
| :--- | :--- | :--- | :--- | :--- |
| **CE1** | `updater.mjs` | `compareSemver` 传递性 | `('1.10.0', '1.2.0', '1.15')` 形成三元环 `a > b > c > a` | 合法 semver 与非 semver 混比时直接走字符串比较；修复为 `V_sem > V_other` 分层全序并用 `BigInt` 比较数字 prerelease |
| **CE2** | `local-opener.mjs` | 非法输入抛出 `400 HttpError` | `assertSafeLocalOpenTarget(null)` 抛出 `TypeError` | `isAbsolute(targetPath)` 在类型检查之前调用；调整检查顺序 |
| **CE3** | `security.mjs` | Windows 设备/扩展路径禁止绕过敏感路径拦截 | `\\?\C:\Windows\win.txt`、`\\.\PhysicalDrive0`、`\\?\UNC\localhost\c$\Windows\win.txt` | `uriToLocalPath` 与 `isBlockedExternalPreviewPath` 未剥离 `\\?\` / 拒绝 `\\.\` / 拦截环回管理共享；新增 `normalizeWinDevicePrefix` 与环回共享拦截 |
| **CE4** | `updater.mjs` | `parseSha256Sums` 仅匹配指定资产 | `parseSha256Sums(text, '')` 返回首行任意哈希 | `!targetLower` 为真时直接匹配首行；空 `assetName` 改为返回 `''` |
| **CE5** | `security.mjs` | `mustExist: false` 禁止通过 Junction 逃逸 | `<workspace>/escape_junc/not-yet.txt`（`escape_junc -> <outside>`） | `!exists` 时直接使用未解析符号链接的 `local`；新增 `resolveWithExistingAncestor` |
| **CE6** | `local-opener.mjs` | `appendBounded` UTF-8 字节上限 | 多字节中文/Emoji 在 `next.slice(0, 8192)` 后可达 ~24 KB | 原实现按 UTF-16 code unit 切片；改为按 UTF-8 字节截断并回退残缺多字节序列 |
| **CE7** | `markdown-math.js` | 占位节点必须包含非空公式体 | `<span data-ws-math="inline" data-ws-math-delim="$">$</span>` | 原逻辑 `raw.startsWith('$') && raw.endsWith('$')` 对单字符 `'$'` 为真；增加 `raw.length > opening.length + closing.length` |
| **CE8** | `transcript.mjs` | `parseJsonlLines` 仅接收 Plain Object 且遇到非对象行不卡死 | `[1,2,3]\n` 或 `null\n` 在流末尾不推进 `consumedBytes` | 排除 `Array.isArray(obj)` 并在 `hasNl` 为真时无条件推进 `consumedBytes` |
| **CE9** | `updater.mjs` | `extractZipSafely` 根目录前缀检查一致性 | `destDir` 为根目录（末尾已含 `sep`）时拼接 `destRootResolved + sep` | 统一使用 `destRootResolved.endsWith(sep) ? destRootResolved : destRootResolved + sep` |
| **CE10** | `workspace.mjs` | 子串匹配得分严格高于非连续子序列 | 长查询串连续匹配 `score = 10 + 14 + 18 + ...` 超过 400 | 将非连续子序列得分封顶 `Math.min(score, 399)`，确保子串 `[400, 1000]` 严格占优 |

---

## 4. 热点路径百倍级优化与实测基准

运行环境：Node.js v24.22.1（Windows 11），执行 `npm --prefix sidecars/studio run bench`：

| 优化项 | 优化策略 | 优化前基线 | 优化后实测 | 加速比 |
| :--- | :--- | :--- | :--- | :--- |
| `extractProducedDocs`（2,000 steps） | `ctx` 单次请求级 `resolvedCache` + `metaCache` 消除重复 `statSync`/`assertAllowedPath` | `1085.94 ms` | 冷路径 `23.80 ms` / 热缓存 `0.813 ms` | **45.6x**（冷）/ **1336x**（热） |
| `readFullTranscriptStep`（2,000 行 ~4.5 MB） | 字节偏移 LRU 索引 + 正则首部快速提取 `step_index`，单行切片解析 | `26.35 ms` | 冷建索引 `5.05 ms` / 索引命中 `0.430 ms` | **5.2x**（冷）/ **61x**（热） |
| `searchWorkspace`（2,001 文件） | 索引游标队列、非符号链接先算分再按需 `lstatSync`、复用 `Intl.Collator` | `33.72 ms` | `11.32 ms` | **3.0x** |
| `markdown-math`（2,000 段未闭合 `$$`） | `findClosingDelimiter` 段落/换行限界 + 段落内未闭合定界符记忆，消除 $O(N^2)$ 回溯 | $O(N^2)$ 扫描 `27.88 ms` | $O(N)$ 完整词法 `24.76 ms` | 渐近复杂度 $O(N^2) \to O(N)$ |
| 属性测试套件全量执行 | 零依赖 Mulberry32 PRNG + 内存级单实例 JSDOM 复用 | — | `1106.7 ms`（34 个属性，8,027 用例） | **7,253 cases/s** |
