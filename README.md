# dsh-workbench-hub · DeepSeek Harness 多工作台聚合插件

为 **DeepSeek Harness (`dsh` / `dsh-web`)** 开发的**多工作台聚合插件**。支持自定义创建多个独立工作台并配置专属左侧导航图标，将多个工作空间下的**大模型会话**、**指定文件**与**文件夹**聚合到同一视图中，可选置顶引入**定时任务完整视图**，并提供**待办角标 + 原生大模型工具 + SSE 实时同步**、**沉浸式会话续聊**、**多格式文件直接预览**以及 **iframe 嵌入 / 反向代理子路径**支持。

---

## 核心特性

### 1. 多工作台管理与自定义图标
- **多工作台配置**：在「系统设置 → 工作台设置」中自由新建、切换、重命名、排序（左移 / 右移调整左侧主导航栏顺序）及删除多个独立工作台（如“数据治理”“测试工作台”“研发编程”等）。
- **12 种内置语义图标**：提供工作台、数据治理、视频剪辑、研发编程、数据分析、文档资料、AI 创意、知识库、项目推进、办公事务、安全合规、运营协同 12 种 SVG 图标，动态注册到 DSH 左侧主导航栏；重命名或调整顺序不会卸载已打开的会话。
- **独立内容与向后兼容**：每个工作台独立配置「定时任务开关」及聚合的工作空间列表；持久化结构升级至 `v2`，自动兼容并平滑迁移旧版 `v1` 单工作台配置。

### 2. 「工作台设置」系统设置选项卡
- **定时任务开关**：按工作台独立控制是否在目录树顶部第一项引入 `dsh-web` 完整定时任务页面。
- **工作空间内容聚合**：选择工作空间后联动加载该空间下的大模型会话、文件与文件夹（**自动过滤 `.` 开头的隐藏文件与隐藏目录**），支持关键字实时筛选。
- **智能回显与合并**：选择已添加过的工作空间时自动回显并勾选已有项，修改后点击「保存更新」即可去重同步，避免重复根节点。
- **一/二级拖拽排序与待办快捷设置**：支持工作空间之间的一级拖拽/按钮排序，以及同一工作空间内会话、文件、文件夹的二级混合拖拽排序；支持在列表中直接为文件/文件夹行内输入待办数量（填 `0` 或留空即清除）。

### 3. 「工作台」双栏沉浸式主视图
- **极简目录树（可调宽度）**：严格按「工作台设置」排序渲染，支持拖拽分隔条调节目录树宽度（`200px`–`480px`）；文件夹支持逐级懒加载展开（同样过滤隐藏文件/目录）；每个节点带有清晰的类型图标，失效或被删除的资源置灰提示「已失效」。
- **右侧主内容区**：
  - 进入工作台自动选中目录树第一项有效内容；
  - **定时任务**：完整复用 `dsh-web` 原生定时任务管理页面；
  - **大模型会话**：通过 `SessionProvider` 与 `conversation.content` Factory 原生嵌入对话流与输入框，支持在工作台内直接续聊或一键跳转到主对话页；
  - **多格式文件沉浸式预览**：点击文件时自动切换为全区沉浸式预览，支持：
    - **Word (`.doc` / `.docx`) & PPT (`.ppt` / `.pptx`)**：优先调用宿主机 `ctx.officeKit` 转为 PDF 内嵌预览；若运行容器未配置系统字体，自动降级为内置零依赖 OOXML 文档/幻灯片结构预览；
    - **Excel / CSV / TSV (`.xlsx` / `.xls` / `.csv` / `.tsv`)**：多 Sheet 切换与表格数据预览；
    - **Markdown (`.md` / `.markdown` / `.mdx`)**：GFM 富文本渲染（支持表格、代码块高亮与源码切换）；
    - **draw.io (`.drawio`)**：直接复用已挂载的 `/dsh-drawio/runtime/index.html` 离线画布预览；
    - **PDF / 图片 / HTML / 代码 / 纯文本**：原生内嵌或行号语法高亮预览；
    - **未支持格式**：友好提示并支持一键下载。

### 4. 待办角标、大模型原生工具与 SSE 实时同步
- **文件与文件夹待办汇总**：支持为任意文件或文件夹标记待办数量（显示 `待办:N` 徽标）与摘要备注；文件夹自动汇总自身与所有子项的待办总数，鼠标悬停展示明细及更新来源（手动设置 / 大模型自动更新）。
- **原生大模型工具（`@deepseek-ai/dsh-tools`）**：插件自动向会话内大模型注册两个工具，AI 在分析清单、报表或文档后可直接更新目录树待办：
  - `workbench_set_todo`：设置或清除指定文件/文件夹的待办数量与备注（支持传绝对路径 `filePath` 自动匹配所属工作空间，或传 `workspaceId` + 相对路径 `path`；`count = 0` 清除）。
  - `workbench_get_todos`：查询当前工作台所有或指定工作空间/路径下的待办清单。
- **SSE 实时同步 & REST API**：大模型工具或外部脚本通过 `/dsh-workbench/api/todos` 更新待办后，服务端经 `/dsh-workbench/api/events`（Server-Sent Events）主动推送，前端目录树角标即时刷新。

### 5. 嵌入式模式与反向代理前缀支持
- **反向代理自适应**：自动识别 `window.__DSH_PROXY_PREFIX__` 或 `/dsh-proxy` 路径前缀，无缝适配挂在 Nginx / 网关子路径下的 DSH 部署。
- **iframe 嵌入与外部联动**：通过 `?embed=1&workbench=<workbenchId>` 嵌入第三方门户时，自动收起 DSH 原生侧边栏并定位至指定工作台（兼容 DSH Token 重定向），且支持宿主页面通过 `postMessage` 动态切换工作台：
  ```js
  iframe.contentWindow.postMessage(
    { type: 'dsh-workbench:select', workbenchId: 'workbench-default' },
    window.location.origin,
  )
  ```

---

## 界面截图

### 1. 系统设置 → 工作台设置（多工作台管理与自定义选择工作台下所属的模型会话、文件及文件夹）
<img width="1569" height="1572" alt="image" src="https://github.com/user-attachments/assets/2f462ff3-0966-40e0-9a87-8aa439691e88" />


### 2. 系统设置 → 已配置展示列表（拖拽排序与行内待办设置,也可通过大模型设置待办事项）
<img width="1578" height="1562" alt="image" src="https://github.com/user-attachments/assets/29ae1b07-06cf-4111-8184-a610adcbef54" />


### 3. 工作台主界面 · 定时任务视图（多工作台侧边栏与待办角标）
![工作台-定时任务](docs/screenshots/02-workbench-schedule.png)

### 4. 工作台主界面 · 大模型会话交互
![工作台-大模型会话](docs/screenshots/03-workbench-conversation.png)

### 5. 工作台主界面 · 文件沉浸式预览（Markdown）
![工作台-Markdown预览](docs/screenshots/04-workbench-markdown.png)

### 6. 工作台主界面 · 文件沉浸式预览（draw.io 流程图）
![工作台-drawio预览](docs/screenshots/05-workbench-drawio.png)

---

## API 与大模型工具概览

| 类别 | 名称 / 端点 | 说明 |
|---|---|---|
| LLM Tool | `workbench_set_todo` | 设置或清除文件/文件夹待办数与备注（支持 `filePath` 或 `workspaceId` + `path`） |
| LLM Tool | `workbench_get_todos` | 查询待办汇总列表（支持按 `workspaceId` / `filePath` 过滤） |
| HTTP SSE | `GET /dsh-workbench/api/events` | 实时推送配置与待办变更事件（`event: update`） |
| HTTP API | `GET / PUT /dsh-workbench/api/config` | 读取或保存工作台配置（v2） |
| HTTP API | `GET / PUT / POST / DELETE /dsh-workbench/api/todos` | 查询、批量设置或清除待办事项 |
| HTTP API | `GET /dsh-workbench/api/workspaces` · `/scan` · `/list` · `POST /validate` | 工作空间与目录浏览、路径有效性校验 |
| HTTP API | `GET /dsh-workbench/api/file-meta` · `/file-raw` · `/file-office-pdf` · `/file-office-fallback` | 多格式文件元数据、原文件流、Office 转 PDF 及 OOXML 兜底解析 |

---

## 安装与构建

### 环境要求
- DeepSeek Harness (`dsh`) `>=0.2.0 <0.3.0`
- Node.js `>=20`

### 本地构建
```bash
npm install
npm run build
```
构建产物输出至 `lib/index.js`（Host 端 ESM）与 `lib/client.js`（Client 端 lazy-CJS factory）。

### 安装到 DSH Web Profile
```bash
# 从本地目录安装
dsh plugin --profile web add ./dsh-workbench-hub

# 或从 GitHub 安装
dsh plugin --profile web add github:flying-viber/dsh-workbench-hub
```
安装完成后重启 `dsh` 服务即可在左侧主导航栏与系统设置中看到对应工作台入口与「工作台设置」。

---

## 目录结构

```text
dsh-workbench/
├── cordis.patch.yml                 # Host 插件挂载声明
├── package.json                     # DSH Bundle 与 Client 清单
├── scripts/build.mjs                # Host / Client 构建脚本
├── docs/screenshots/                # 界面预览截图
└── src/
    ├── shared/types.ts              # 配置(v1/v2)、图标、待办汇总与 API 共享类型
    ├── host/
    │   ├── index.ts                 # StorageDomain 持久化、SSE、原生 LLM 工具与鉴权 HTTP 路由
    │   ├── workspace-fs.ts          # 安全路径校验、隐藏文件过滤与文件读取
    │   └── office-fallback.ts       # 零依赖 OOXML (.docx/.pptx) 兜底解析
    └── client/
        ├── index.ts                 # 动态多工作台注册、嵌入模式与设置入口
        ├── api.ts                   # 配置 Store、SSE 订阅、代理前缀与 API 封装
        ├── icons.tsx                # 12 种工作台图标与多格式文件 SVG 图标
        ├── styles.css               # 自适应明暗主题与嵌入模式样式
        ├── settings/
        │   └── WorkbenchSettingsSection.tsx
        └── workbench/
            ├── WorkbenchPage.tsx
            ├── WorkbenchTree.tsx
            ├── ScheduleHostView.tsx
            ├── ConversationHostView.tsx
            └── FilePreviewHostView.tsx
```

## License

MIT
