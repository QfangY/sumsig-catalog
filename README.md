# SUMSIG 产品目录 · sumsig-catalog

把三份 Excel 产品清单与十三本家具图册整合成一个可直接访问的静态产品目录网站：左侧目录树、右侧表格与图册阅读器、全局检索，部署在 GitHub Pages 上。

- 线上地址：<https://qfangy.github.io/sumsig-catalog/>（部署后生效）
- 数据源：`SUMSIG.xlsx`、`LIHUI.xlsx`、`Furniture Catalog - Product List.xlsx`、13 本产品 PDF 图册

---

## 一、项目概览

| 项目 | 内容 |
| --- | --- |
| 站点性质 | 纯静态站点，原生 HTML / CSS / JavaScript（ES Module），零构建、零运行时依赖 |
| 数据生产 | `tools/build_data.py` 一次性把 xlsx / pdf 转换为 JSON + WebP |
| 托管 | GitHub Pages（`main` 分支根目录，已放 `.nojekyll` 关闭 Jekyll） |
| 目录规模 | 3 个工作簿共 49 个工作表、2235 条产品记录、2257 张产品图；13 本图册共 1716 页 |
| 仓库体积 | 源文件不入库，站点资源共约 158 MB |

| 资源 | 说明 | 体积 |
| --- | --- | --- |
| `media/products/*.webp` | 表格内嵌产品图，按内容哈希去重，宽 ≤1000px | 25.7 MB |
| `media/pdf/<id>/*.webp` | 图册逐页图片，宽 1800px | 131.1 MB |
| `data/tables/*.json` | 单元格数据与图片索引 | 0.6 MB |
| `data/pdf/*.json` | 每页尺寸 + 文字层 | 0.3 MB |
| `data/search.json` | 全局搜索索引（2235 条记录 + 1716 页文字） | 0.6 MB |

> 原始 `*.pdf` / `*.xlsx` 共约 1.2 GB，单文件最大 175 MB，超过 GitHub 100 MB 限制，因此**不入库**（已写入 `.gitignore`），站点只用预生成的压缩资源。

## 二、已实现功能（修改前请先读本节，避免破坏既有能力）

### 1. 侧边栏目录（`.sidebar`）

- 4 个大类：`SUMSIG Building Materials`、`LIHUI MEP Materials`、`Furniture Catalog`、`Furniture Gallery`（图册）。
- 大类点击手风琴展开/收起，展开状态持久化到 `localStorage`（键 `sumsig.open`）。
- 小类：表格显示 `N items` 徽标，图册显示 `N p` 页码徽标。
- 顶部筛选框实时过滤工作表名，过滤时自动展开所有匹配分组；无匹配显示空态文案。
- 当前选中项高亮并在目录内自动滚动可见。

### 2. 表格视图

- 列结构来自 Excel 表头（产品名 / 规格 / 产品图 / 包装图），图片列按实际数据识别（该格有图即渲染缩略图，如 `Package Detail` 也会出图）。
- 粘性表头 + 斑马纹 + 悬停高亮 + 行号；220 行级表格一次渲染，无需分页。
- 缩略图点击打开灯箱，多图可切换（按钮 / ← → / Esc）；无图行显示 `NO IMG` 占位。
- 列表区只保留表头与数据行：标题说明条、表内筛选框、CSV 导出、紧凑切换均已移除，定位靠顶栏面包屑。

### 3. 图册阅读器（`assets/js/reader.js`，类 `PdfReader`）

- 沉浸式全幅：整个右侧区域就是图册内容，不套面板窗口（无圆角/边框/阴影/外边距），也没有顶部工具条；页面从窗口顶端开始铺满，底部仅有一个半透明页码/缩放胶囊，鼠标移动时浮现、静止 2.6 秒后自动淡出。
- 鼠标操作：`Ctrl + 滚轮` 放大（普通滚轮保持滚动翻页；最小为适应宽度的 100%，不再缩小），按住左键拖动平移，双击在 1× 与 1.8× 间切换；键盘 `← →` / `Home` / `End` 翻页，`T` 缩略图，`F` 页内检索，`0` 回到适应宽度。
- 移动端保留目录按钮，避免隐藏顶栏后无法返回列表。
- 逐页 WebP 渲染，`IntersectionObserver` 预加载视口 ±1600px 的页面。
- 导航：连续滚动 + 翻页快捷键、缩略图抽屉（`T`）、页内检索（`F`），当前页写入 URL。
- 缩放：`Ctrl + 滚轮`、`+`/`-` 按钮、双击（1× ↔ 1.8×），已知缩放比例换算滚动锚点，缩放时保持阅读位置。
- 模式：Fit width / Fit page；缩放后切换为自定义模式。
- 平移：鼠标按住拖拽（仅鼠标，避免与触屏滚动冲突）。
- 缩略图抽屉：按页面比例占位后懒加载，当前页自动高亮并滚动可见。
- 页内检索：用 PDF 文字层建立每页文本，命中列表点击跳页并高亮页面边框。
- 全屏：整块面板进入 Fullscreen。
- 当前页写入 URL（`#/p/<组>/<图册>/<页>`），可分享到具体页。

### 4. 全局搜索

- 顶部搜索框，快捷键 `/` 聚焦，`Esc` 关闭，`Enter` 打开第一条结果。
- 索引按需加载 `data/search.json`（约 0.6 MB），覆盖 2235 条产品记录与 1716 页图册文字。
- 结果按「产品清单 / 图册页面」分组，显示上下文片段并高亮关键词。
- 点击结果：表格直达对应行（滚动 + 闪烁定位），图册直达对应页。

### 5. 视觉与交互规范

- 配色：深青灰侧边栏 `#14312f → #0d2321`，主区青灰渐变底，卡片近白偏青 `#f2f8f6`，强调色 `#0f766e` + 琥珀 `#de8a3a`；不使用大面积纯白。
- 卡片：`--shadow-card` 四周加深阴影 + 顶部内高光，18px 圆角。
- Memphis 几何点缀（侧边栏圆点 / 三角 / 虚线圆）以 `pointer-events:none` 装饰层实现，不影响交互。
- 骨架屏：目录骨架、表格骨架、图册页 shimmer 占位，数据到位后替换。
- 响应式：≤860px 侧边栏转为抽屉（含遮罩），工具条换行，表格横向滚动。
- 动效统一 `cubic-bezier(.22,.61,.36,1)`，并支持 `prefers-reduced-motion`。

### 6. 路由（hash）

| 路由 | 说明 |
| --- | --- |
| `#/t/<book>/<sheet>` | 打开工作表 |
| `#/t/<book>/<sheet>?row=12` | 打开工作表并定位到第 13 行 |
| `#/p/home/<pdf>/<page>` | 打开图册并跳到指定页 |
| `#/` | 重定向到第一本书的第一张表 |

## 三、目录结构

```text
sumsig-product/
├─ index.html                  站点骨架（侧边栏 / 顶栏 / 工作区 / 灯箱）
├─ assets/
│  ├─ css/app.css              全部样式（变量、布局、表格、阅读器、骨架屏、响应式）
│  ├─ js/app.js                目录树、路由、表格视图、全局搜索、灯箱
│  ├─ js/reader.js             PdfReader：图册阅读器
│  └─ favicon.svg
├─ data/
│  ├─ manifest.json            目录树总索引（4 大类 → 小类）
│  ├─ tables/<book>/<sheet>.json   工作表数据
│  ├─ pdf/<id>.json            图册页尺寸 + 每页文字
│  └─ search.json              全局搜索索引
├─ media/
│  ├─ products/<hash>.webp     产品图（去重）
│  └─ pdf/<id>/<nnn>.webp      图册页面图
├─ tools/build_data.py         数据构建脚本（源文件 → 站点资源）
├─ .gitignore                  忽略原始 pdf / xlsx
└─ .nojekyll                   关闭 GitHub Pages 的 Jekyll 处理
```

## 四、数据构建

```powershell
python tools\build_data.py tables   # 只重建表格数据与产品图
python tools\build_data.py pdf      # 只重建图册页面图与文字
python tools\build_data.py all      # 全量重建
```

构建要点（`tools/build_data.py`）：

1. **表格值**：`openpyxl` 只读模式读取，去掉尾部空行、错误值（`#VALUE!` 等）转为空串，整数浮点去掉 `.0`。
2. **产品图**：同时解析两种来源——
   - 浮动图片：`xl/drawings/*.xml` 的 `from` 行列锚点 → 对应到行/列（兼容带/不带 `xdr:` 前缀的两种写法）；
   - 单元格内嵌图（Excel 365 / WPS「置于单元格内」）：`vm` → `metadata.xml` → `rdrichvalue.xml` → `richValueRel.xml` → rels → media。
3. **图片压缩**：按 SHA1 去重，最长边超过 1000px 等比缩小，输出 WebP q78。
4. **图册**：`PyMuPDF` 渲染 1800px 宽页面（`PDF_WIDTH`）、WebP q74（`PDF_QUALITY`），同时抽取每页文字（截断 600 字）供页内检索。
5. **汇总**：写 `manifest.json`（目录树）与 `search.json`（搜索索引）。脚本支持只重建一部分（`tables` / `pdf`），另一部分从既有 manifest 继承。

## 五、本地预览

```powershell
python -m http.server 8123
# 打开 http://127.0.0.1:8123/
```

需通过 HTTP 访问（`fetch` 读取 JSON，`file://` 协议会被浏览器拦截）。

## 六、部署（GitHub Pages）

```powershell
git init
git add .
git commit -m "feat: SUMSIG 产品目录站点"
git branch -M main
git remote add origin https://github.com/QfangY/sumsig-catalog.git
git push -u origin main
gh api -X POST repos/QfangY/sumsig-catalog/pages -f 'source[branch]=main' -f 'source[path]=/'
```

## 七、已知约束与注意

1. 原始 PDF / Excel **不能**入库（超 100 MB 单文件限制）；重新构建需要本地保留源文件。
2. 图册为图片渲染，页内文字不可选中复制，但可通过「页内检索」定位；文字来自 PDF 文字层，扫描页无文字。
3. 阅读器按页懒加载，首次快速拖动到远处页面会有短暂占位。
4. 表格图片与图册图片均为 WebP，需现代浏览器（Chrome 32+ / Edge 18+ / Safari 16+ / Firefox 65+）。
5. 增删工作表或图册后需重跑 `build_data.py`，`manifest.json` 会同步更新，前端无需改动。

## 八、操作日志

> 记录每一次结构性修改；失效的旧记录会被替换，保持本节只反映当前有效状态。

| 日期 | 变更内容 | 涉及文件 | 说明 |
| --- | --- | --- | --- |
| 2026-12-30 | 界面全英文化 | `index.html`、`assets/js/app.js`、`data/manifest.json` | 四个大类改为英文（SUMSIG Building Materials / LIHUI MEP Materials / Furniture Catalog / Furniture Gallery），侧栏筛选、底部署名、搜索框、面包屑、空态与提示、灯箱按钮等界面文案全部英文，仅保留数据内容本身 |
| 2026-12-30 | 表格只保留表头与数据行 | `assets/js/app.js` | 移除表格上方的标题说明条与「筛选本表内容 / 导出 CSV / 紧凑」按钮，表格区域直接从列头开始 |
| 2026-12-30 | 全站改中性白配色、侧边栏收窄 | `assets/css/app.css`、`index.html` | 移除青绿主色与 Memphis 装饰，侧边栏改为白底深字并收窄至 248px（1080 以下 226px）；主背景浅灰、卡片纯白，图册舞台改中性深灰；表格中非图片列的图片（如 Package Detail）现在也会显示缩略图；静态资源加版本号避免旧缓存 |
| 2026-12-30 | 图册只允许放大 | `assets/js/reader.js` | 缩放下限锁定为适应宽度（100%），滚轮向下、`-` 键与双击复位都不会小于该尺寸 |
| 2026-12-30 | 缩放改回 `Ctrl + 滚轮` | `assets/js/reader.js` | 普通滚轮恢复为滚动翻页，缩放需配合 Ctrl/⌘；底部提示文案同步更新 |
| 2026-12-30 | 图册改为无窗口全幅 + 纯鼠标操作 | `assets/js/app.js`、`assets/js/reader.js`、`assets/css/app.css` | 去掉图册的面板圆角/边框/背景与顶部工具条，整个右侧区域只显示图册；滚轮直接缩放、按住拖动平移、双击放大，缩略图与页内检索改由 `T` / `F` 触发；页码与缩放收进底部自动淡出的半透明胶囊 |
| 2026-12-30 | 图册大类改英文 + 图册沉浸模式 | `data/manifest.json`、`tools/build_data.py`、`assets/**` | 第四大类别「家居总览」改为 `Furniture Gallery`，图册徽标改「N p」、工具条与页内检索文案全部英文化；进入图册时隐藏顶部栏与标题说明条，图册铺满右侧；缩略图按页面比例占位，避免加载前出现空白细条 |
| 2026-12-30 | 首次部署到 GitHub Pages | `.gitignore`、`.nojekyll` | 排除原始 1.2 GB 源文件，关闭 Jekyll，启用 Pages |
| 2026-12-30 | 修复：灯箱默认显示、目录定位与装饰遮挡 | `assets/css/app.css`、`assets/js/app.js` | `hidden` 属性被 `display:flex` 覆盖导致遮罩常驻，补 `.lightbox[hidden]`；当前项在折叠分组内无法滚动定位，改为先展开再 `requestAnimationFrame` 滚动；侧边栏几何装饰移到品牌区避免压住筛选框 |
| 2026-12-30 | 优化：阅读器滚动定位与缩放留白 | `assets/js/reader.js` | 页码计算由遍历 1716 个节点改为预计算偏移 + 二分；修复 `ResizeObserver` 循环告警；舞台左右留白随宽度自适应 |
| 2026-12-30 | 修复：分模式重建导致搜索索引被清空 | `tools/build_data.py` | `tables` / `pdf` 单独重建时从既有 `search.json` 继承另一半数据 |
| 2026-12-30 | 项目初始化，建立数据管线与站点骨架 | `tools/build_data.py`、`index.html`、`assets/**`、`data/**`、`media/**` | 解析 3 个 xlsx（含单元格内嵌图与浮动图两种来源）与 13 本 PDF，生成 JSON + WebP；完成侧边栏、表格视图、图册阅读器、全局搜索、骨架屏与响应式 |
