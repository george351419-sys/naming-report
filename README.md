# 起名报告 · 只读站

「起名助手 · 精算版」的**只读报告站**。这个站不生成名字，只负责把一份报告渲染出来——报告数据全部编码在链接 `#` 后面的片段里，不上传任何服务器。

## 站里有什么

| 文件 | 作用 |
|---|---|
| `index.html` | 说明页（站点根）。讲清这站只放只读报告、怎么用、不能做什么。**本文件由 `web/_landing.html` 生成，请勿手改。** |
| `share.html` | 只读报告渲染器：读链接里的 `#r=…`，把报告画出来。手机上也能看。 |
| `report.js` | 报告渲染与数据编解码，与本地生成页**同源同版本**。 |
| `app.js` | 打分与同名估算的纯 JS 通道，`share.html` 复用它来算区间与补位标记。 |
| `data.js` | 1,223 字数据集（含 `meta.engine` 版本号）。 |
| `caliber.html` | 口径页：17 个维度逐条写清单位／尺／上下界／权重／边界。由 `work/p67/mkcaliber.py` 生成。 |
| `caliber_cases.html` | 反例集：六个「什么时候这份报告不该当真」的具体情况，数字当场算。由 `work/p68/mkcases.py` 生成。 |
| `kernel.js` | 内核加载辅助（只读页不需要 Pyodide，此文件为历史兼容保留）。 |

## 同步方式（唯一正确姿势）

**不要手动 `cp`。** 从项目根目录跑：

```sh
sh work/p64/sync_site.sh
```

它会：复制 `report.js app.js data.js share.html caliber.html caliber_cases.html` → 从 `naming/__init__.py` 读 `__version__` 填进说明页页脚 → 回念校验（版本没填上、根页不像说明页，直接报错退出）。

> 教训：曾经手动 `cp web/index.html naming-report-site/`，把说明页覆盖成了生成页。线上没有 Pyodide，根地址于是又变回一个永远转圈的页面。`index.html` 只从 `web/_landing.html` 来。

## 版本号只有一个出处

站点页脚、`data.js` 的 `meta.engine`、生成页标题，三处都从 `naming/__init__.py` 的 `__version__` 带出。改版本只改那一行，然后重跑导出与同步：

```sh
PYTHONPATH=. python3 work/p11/export_web2.py    # 重写 web/data.js（含 meta.engine）
PYTHONPATH=. python3 work/p67/mkcaliber.py      # 重写 web/caliber.html（口径页）
PYTHONPATH=. python3 work/p68/mkcases.py        # 重写 web/caliber_cases.html（反例集）
sh work/p64/sync_site.sh                        # 同步到本站并填说明页页脚
```

三样都要重跑：口径页与反例集都是**生成**出来的，只改版本不改页，页脚版本会对不上，测试会失败。

## 关于 `reports/`（已删除）

这里原来放着 7 个早期 demo 页（`demo.html`、`demo_p33.html`、`demo_s.html`、`card_s.html`、`demo_gen.html`、`demo_share.html`、`quota_audit.html`）。它们是**自包含快照**，冻结在当时的口径（引擎 1.31.0 那一代），既没有被任何页面链到，也不会随版本更新。

风险很实在：有人搜到或翻到，会以为那就是现在的产品。

已整体删除；需要对照历史时从 git 取回（删除前最后一个提交是 `3b9c488`）：

```sh
git show 3b9c488:reports/demo_s.html > /tmp/demo_s.html
```

现在站里只有「一个说明页 + 一个只读页」，没有会误导人的残留。示例报告改用 `index.html` 上的「看一份示例报告」按钮，它指向 `share.html#r=…`，永远是当前版本渲染的。
