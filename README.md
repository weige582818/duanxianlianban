# 短线连板 · 一进二研究台

一个可直接部署到 GitHub Pages 的静态研究看板。页面读取 `data/dashboard.json`，不依赖后端、数据库或登录系统。

## 页面能力

- 最近交易日的候选列表、评分、竞价缺口与结果标记
- Hermes 当日“竞价寻龙”早盘推送全文与完整收盘复盘
- 日期、名称、代码、行业筛选，以及仅看推送/全部候选切换
- 历史候选明细、每日推送数、命中数与命中率趋势
- 市场宽度、首板池、板块梯队与连板高度
- 复盘归因、策略类型表现、失败原因与跟踪池
- 深色/浅色主题、移动端布局、键盘操作与本地收藏

## 更新数据

本机 Hermes 新数据写入后，可以直接运行一键发布脚本：

```powershell
.\scripts\publish_dashboard.ps1
```

脚本会导出最新数据、提交 `data/dashboard.json` 并推送到 GitHub。没有新变化时不会创建空提交。

也可以分步执行：

```powershell
& "C:\Users\Administrator\AppData\Local\hermes\hermes-agent\venv\Scripts\python.exe" .\scripts\export_dashboard.py
git add data/dashboard.json
git commit -m "data: refresh dashboard"
git push
```

默认读取：

```text
C:\Users\Administrator\AppData\Local\hermes\skills\xunlongjue\hermes_stock.db
```

也可显式指定来源或输出：

```powershell
python .\scripts\export_dashboard.py --db "D:\path\hermes_stock.db" --out ".\data\dashboard.json"
```

导出内容只包含看板所需的行情、候选、复盘统计和公开文本，不包含 Hermes 配置、登录凭据、聊天记录或数据库原始 `raw_json`。

## 本地预览

由于页面通过 `fetch` 读取 JSON，建议启动一个静态服务器：

```powershell
python -m http.server 8080
```

然后打开 `http://127.0.0.1:8080/`。

## GitHub Pages

仓库已包含 `.github/workflows/pages.yml`。推送到 `main` 后：

1. 打开仓库 `Settings → Pages`。
2. 在 `Build and deployment → Source` 选择 `GitHub Actions`。
3. 等待 `Deploy static dashboard to GitHub Pages` 工作流完成。
4. 页面地址通常为 `https://weige582818.github.io/duanxianlianban/`。

## 数据口径

- “首板池”来自 `first_boards` 的最新交易日。
- “历史命中”按 `daily_screen` 中已推送候选在下一交易日涨停统计。
- 价格、市值、金额均由本地 Hermes 数据库导出，页面仅展示两位以内的常用精度。
- 本页面只用于研究和学习，不构成投资建议，不承诺收益。
