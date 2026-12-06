# 决策记录：记忆文件树展开与收起状态（Issue #6）

- **关联 Issue**：[burnerous/antigravity-sidecar-studio#6](https://github.com/burnerous/antigravity-sidecar-studio/issues/6)
- **状态**：已定案

## 背景与目标

用户习惯在查看和批注 `.md` 文档时隐藏左侧文件树以获得更宽敞的阅读区，但此前文件树折叠状态仅保存在前端内存中，每次重新加载面板或从深链打开文档都会重置为展开（宽屏默认展开，窄屏 `< 520px` 默认收起）。需要在不破坏窄屏抽屉交互和现有极简模式的前提下，持久化记忆文件树的展开/收起状态。

## 已确定决策

### D1｜持久化范围与存储层
- **结论**：仅持久化文件树展开/收起状态（`treeCollapsed: boolean`，默认 `false`），复用现有 `localStorage`（`ws-studio-appearance`）+ 后端 `GET/POST /api/ui/prefs`（`ui-prefs.json`）双层同步机制；不持久化文件树拖拽宽度（`--ws-tree-width`）。
- **理由**：聚焦 Issue #6 最小闭环，同时通过后端 `ui-prefs.json` 避免 Antigravity 重启或 sidecar 动态端口变化导致仅靠 `localStorage` 丢失偏好。

### D2｜窄屏抽屉（`< 520px`）与宽屏偏好解耦
- **结论**：`treeCollapsed` 仅表示宽屏（`>= 520px`）下的默认偏好。窄屏（`< 520px`）下文件树以覆盖式抽屉展示，启动时始终收起以避免遮挡文档；窄屏下的抽屉切换、点选文件自动收起、点击遮罩收起均**不覆写**持久化的宽屏偏好。
- **理由**：窄屏抽屉是临时浮层而非常驻侧栏，两者语义不同，解耦可防止相互污染。

### D3｜「在文件树中定位」不改写偏好
- **结论**：调用 `revealFileInTree`（「定位文件」按钮 / 标签右键菜单）时，仅在当前会话临时展开文件树，**不写入**持久化 `treeCollapsed`。
- **理由**：定位是一次性操作，不应静默覆盖用户「习惯隐藏文件树」的长期偏好。

### D4｜空态（欢迎页）始终遵守偏好
- **结论**：即使当前没有打开任何文件，宽屏下也保持已记忆的 `treeCollapsed` 状态。
- **理由**：顶栏切换按钮（`#toggleTreeBtn`）与快捷键 `Ctrl+\` 始终可用，且关闭最后一个标签页时不会突兀弹出文件树。

### D5｜跨 `520px` 断点自动同步
- **结论**：监听 `matchMedia('(max-width: 519px)')` 变化：由宽屏拖窄至 `< 520px` 时自动收起抽屉防止遮屏；由窄屏拉宽至 `>= 520px` 时恢复已记忆的宽屏偏好 `treeCollapsed`。
- **理由**：与 `styles.css` 中的 `@media (max-width: 519px)` 严格对齐，避免拖窄后出现遮罩盖屏或拉宽后无法恢复宽屏偏好的问题。

### D6｜极简顶栏组合保持现状
- **结论**：当 `chromeCollapsed: true` 与 `treeCollapsed: true` 同时生效时，不在极简子工具栏中额外增加文件树切换按钮，继续通过 `Ctrl+\` 或先展开顶栏来切换文件树。
- **理由**：保持专注阅读栏极简，不引入额外的界面复杂度。

## 技术不变量

1. **首屏防闪烁（Zero-FOUC）**：在 `index.html` `<head>` 同步脚本中读取 `localStorage` 预置首屏收起态（`data-tree-init-collapsed="true"`），启动与首次服务端 `hydrateAppearanceFromServer()` 回填时采用无动画 snap，并记录 `hydrate` 完成前的本地显式交互或定位操作，防止服务端异步回填覆盖用户抢先点击。
2. **外观渲染解耦**：`applyAppearanceToDom()` 不得直接修改文件树展开/收起状态，确保切换皮肤、字号、减少动态效果或极简顶栏时，不会意外收起临时展开的文件树或打开窄屏抽屉。
