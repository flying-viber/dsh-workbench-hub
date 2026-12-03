# dsh-workbench-hub · DeepSeek Harness 工作台插件

为 **DeepSeek Harness (`dsh` / `dsh-web`)** 开发的**「工作台」**插件，支持将多个指定工作空间下的**大模型会话**、**指定文件**与**文件夹**聚合到同一视图中，并可选置顶引入**定时任务完整视图**，提供沉浸式会话续聊与多格式文件直接预览体验。

---

## 核心特性

1. **「工作台设置」系统设置选项卡**
   - **定时任务开关**：一键控制是否在工作台目录树顶部第一项引入 `dsh-web` 完整定时任务页面。
   - **工作空间内容聚合**：选择工作空间后联动加载该空间下的大模型会话、文件与文件夹（**自动过滤 `.` 开头的隐藏文件与隐藏目录**）。
   - **重复添加智能合并**：再次选择已添加过的工作空间时自动提示并去重合并子项，避免重复根节点。
   - **一/二级拖拽排序与编辑**：支持工作空间之间的一级拖拽排序，以及同一工作空间内会话、文件、文件夹的二级混合拖拽排序（新添加时会话默认排在最前，之后可自由调整）。

2. **「工作台」双栏沉浸式主视图**
   - **中间目录树（极简呈现）**：严格按「工作台设置」排序渲染；支持文件夹逐级懒加载展开（同样过滤隐藏文件/目录）；每个节点带有清晰的类型图标（定时任务、工作空间、会话、文件夹、Word、Excel、PPT、Markdown、draw.io、PDF、代码、通用文件等）；失效/被删除资源置灰提示「已失效」。
   - **右侧主内容区**：
     - 进入工作台默认选中目录树第一项；
     - **定时任务**：完整复用 `dsh-web` 原生定时任务管理页面；
     - **大模型会话**：通过 `SessionProvider` 与 `conversation.content` Factory 原生嵌入对话流与输入框，直接在工作台内继续对话；
     - **文件预览**：点击文件时自动隐藏会话界面，将右侧主视图完整用于沉浸式文件预览，支持：
       - **Word (`.doc` / `.docx`) & PPT (`.ppt` / `.pptx`)**：优先调用宿主机 `ctx.officeKit` 转为 PDF 内嵌预览；若运行容器未配置系统字体，自动降级为内置零依赖 OOXML 文档/幻灯片结构预览；
       - **Excel / CSV / TSV (`.xlsx` / `.xls` / `.csv` / `.tsv`)**：多 Sheet 切换与表格数据预览；
       - **Markdown (`.md` / `.markdown` / `.mdx`)**：GFM 富文本渲染（支持表格、代码块高亮与源码切换）；
       - **draw.io (`.drawio`)**：直接复用已挂载的 `/dsh-drawio/runtime/index.html` 离线画布预览；
       - **PDF / 图片 / HTML / 代码 / 纯文本**：原生内嵌或行号高亮预览；
       - **未支持格式**：友好提示并支持一键下载。

---

## 界面截图

### 1. 系统设置 → 工作台设置
<img width="3060" height="1962" alt="image" src="https://github.com/user-attachments/assets/43c92f84-b49d-4896-8bd4-5bd0bc243fca" />


### 2. 工作台主界面 · 定时任务视图
![工作台-定时任务](docs/screenshots/02-workbench-schedule.png)

### 3. 工作台主界面 · 大模型会话交互
![工作台-大模型会话](docs/screenshots/03-workbench-conversation.png)

### 4. 工作台主界面 · 文件沉浸式预览（Markdown）
<img width="3871" height="2023" alt="image" src="https://github.com/user-attachments/assets/e164cce7-00a7-4a07-8605-24ee10ff2c26" />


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
安装完成后重启 `dsh` 服务即可在左侧主导航栏与系统设置中看到「工作台」与「工作台设置」。

---

## 目录结构

```text
dsh-workbench/
├── cordis.patch.yml                 # Host 插件挂载声明
├── package.json                     # DSH Bundle 与 Client 清单
├── scripts/build.mjs                # Host / Client 构建脚本
├── docs/screenshots/                # 界面预览截图
└── src/
    ├── shared/types.ts              # 配置与 API 共享类型
    ├── host/
    │   ├── index.ts                 # StorageDomain 持久化与鉴权 HTTP 路由
    │   ├── workspace-fs.ts          # 安全路径校验、隐藏文件过滤与文件读取
    │   └── office-fallback.ts       # 零依赖 OOXML (.docx/.pptx) 兜底解析
    └── client/
        ├── index.ts                 # 客户端插件注册入口
        ├── api.ts                   # 配置 Store 与 API 封装
        ├── icons.tsx                # 节点与多格式文件 SVG 图标
        ├── styles.css               # 自适应明暗主题样式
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
