/* 起名助手 · 精算版（Pyodide + bazi_core）· 全库 1,223 字
 * 喜用来自 bazi_core（浏览器内 CPython/WASM 原样执行），候选生成与打分在 JS。
 * 本版改动：字库 397 → 1,223（S/A/B 三层可选），雅度 5 级覆盖全库，
 * 并为 1,223 字做了预计算与桶式取前 N，保证全库枚举也在百毫秒级。
 */
(function (global) {
  // P31：舒适度折线，必须与 naming/rarity.py 的 _CURVE 逐点一致
  const COMFORT_PTS = [[0, 0.95], [0.25, 0.90], [0.45, 0.84], [0.75, 0.55], [0.90, 0.30]];
  function comfortOf(x) {
    const p = COMFORT_PTS;
    if (x <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) {
      if (x <= p[i][0]) {
        const t = (x - p[i - 1][0]) / (p[i][0] - p[i - 1][0]);
        return Math.round((p[i - 1][1] + (p[i][1] - p[i - 1][1]) * t) * 1e4) / 1e4;
      }
    }
    return p[p.length - 1][1];
  }

  const DATA = global.DATA;
  const SHENG = { 木: "火", 火: "土", 土: "金", 金: "水", 水: "木" };
  const KE = { 木: "土", 土: "水", 水: "火", 火: "金", 金: "木" };
  const CONF_Q = { A: 1.0, B: 0.8, C: 0.5, D: 0.3 };
  // 八项固定比例（合 100），再按 (1 − 方言权重) 缩放；方言权重由用户调，默认 0.05
  // P39：不再手写——从 DATA.prop 读，与 naming/caliber.py 的 PROP_PCT 同一份数
  const PROP = (DATA && DATA.prop) || { element: 38, coverage: 14, taste: 13, phonetic: 12, quality: 7, shape: 7, rarity: 4, colloc: 5 };
  const PROP_SUM = (DATA && DATA.propSum) || 100;
  const W_DEFAULT_DIALECT = 0.05;
  /* P91：方言权重上界。0.20 不是「超过就不对」，而是再往上撞音名会被压到底、
     越过「名字好坏」这件事本身；界面滑杆 max=20（百分位）必须与这里同源。 */
  const W_MAX_DIALECT = 0.20;

  /* P26 姓名连读：姓与名首字同音／同声母同调／三字同调，只提示不进分 */
  const _VOW = "aeiouv";
  function _head(fin) { for (const ch of (fin || "")) if (_VOW.includes(ch)) return ch; return ""; }
  function _sylOf(py) {
    const base = basePinyin(py || "");
    const sp = splitBase(base);
    return { ini: sp.ini, fin: sp.fin, syl: base };
  }
  function clash(surname, a, b) {
    const sp = (DATA.surnamePy || {})[surname];
    if (!sp || !a || !b) return { level: "", items: [] };
    const S = _sylOf(sp), A = _sylOf(a.p), B = _sylOf(b.p);
    const items = [];
    if (A.syl && A.syl === S.syl) {
      items.push({ kind: "same_syllable", text: `姓「${surname}」与名首字「${a.c}」同音（${sp}／${a.p}），连读会黏成一段` });
    } else if (A.ini && A.ini === S.ini && toneOf(a.p) === toneOf(sp) && _head(A.fin) === _head(S.fin)) {
      items.push({ kind: "same_ini_tone", text: `姓「${surname}」与名首字「${a.c}」同声母同调（${sp}／${a.p}），起头太像` });
    }
    const st = toneOf(sp);
    if (st && toneOf(a.p) === st && b && toneOf(b.p) === st) {
      items.push({ kind: "same_tone_all", text: `全名三字都是第 ${st} 调（${sp} ${a.p} ${b.p}），读起来平` });
    }
    return { level: items.some(i => i.kind === "same_syllable") ? "warn" : (items.length ? "note" : ""), items };
  }

  /* P25 搭配自然度：只判语义重复与同类堆叠，不判好恶 */
  const CAT_MAP = {};
  (function () {
    const img = "海天 波涛 清澄 滋润 流泉 水边地景 深广 云霞 雨雪 雷电气象 天色清明 光明 晴暗 时节 温暖 花草 香草芳美 茂盛 蔬谷 树木 果木 草木生长 柔韧 山形 高峻 山谷水流 石质 玉色光 玉声 美玉 培厚 平坦 光热火性 寒冽 禾谷".split(" ");
    const vir = "德性 诚信 福禄 安宁 思虑 安舒 情志 女德婉顺 女名 德行才俊".split(" ");
    const obj = "玉饰佩 金属器物 楼阁建筑 竹木器 简册 器物 丝帛 色彩 玉部·其它 文墨 衣饰".split(" ");
    const act = "洗涤 纺织动作 治水 行走 言语 繁复 舟行 饮食 滋养".split(" ");
    const plc = "江河专名 城邑 水边地景 地势 居所 土地城邑 祭祀".split(" ");
    const frm = "容貌美 眼目 头面 仪态".split(" ");
    for (const k of img) CAT_MAP[k] = "意象";
    for (const k of vir) CAT_MAP[k] = "德性";
    for (const k of obj) CAT_MAP[k] = "器物";
    for (const k of act) CAT_MAP[k] = "动作";
    for (const k of plc) CAT_MAP[k] = "地名";
    for (const k of frm) CAT_MAP[k] = "形体";
  })();
  const STACK = { 器物: 0.35, 动作: 0.30, 地名: 0.30, 德性: 0.25, 形体: 0.20 };
  function colloc(a, b) {
    const ya = a.y || "", yb = b.y || "";
    if (!ya || !yb) return { score: 1, hits: [] };
    let pen = 0; const hits = [];
    if (ya === yb) { pen += 0.55; hits.push(`两字同义类（${ya}）语义重复 −0.55`); }
    const ca = CAT_MAP[ya] || "其它", cb = CAT_MAP[yb] || "其它";
    if (ca === cb && STACK[ca] && ya !== yb) { pen += STACK[ca]; hits.push(`${ca}叠用（${ya}＋${yb}）−${STACK[ca].toFixed(2)}`); }
    const pair = ca + "|" + cb;
    if (pair === "意象|德性" || pair === "德性|意象" || pair === "意象|形体" || pair === "形体|意象") {
      pen -= 0.15; hits.push("意象＋德性／形貌搭配 +0.15");
    }
    pen = Math.max(-0.15, Math.min(1, pen));
    return { score: Math.max(0, Math.min(1, 1 - pen)), hits };
  }
  function weightsOf(wd) {
    const rest = 1 - wd, out = {};
    for (const k in PROP) out[k] = PROP[k] / PROP_SUM * rest;
    out.dialect = wd;
    out.neutral = -0.10;      // P45：引擎的「中立惩罚」——无定向字占比每 10% 扣 0.01，不占权重预算
    return out;
  }
  // 粤语忌讳音节（有限表，与 Python naming/dialect.py 同源；只提示＋扣分，不整名剔除）
  const CANT_TABOO = {
    syu1: ["输", "书/输同音，港人买书说“买赢”"], hung1: ["凶", "空/凶同音，空屋称“吉屋”"],
    sit6: ["蝕", "舌/蚀同音，猪舌称“猪脷”"], saan3: ["散", "伞/散同音，送伞忌“散”"],
    sei2: ["死", "四/死近音，楼盘跳层避 4"], seoi1: ["衰", "衰运"], cau3: ["臭", ""],
    fu2: ["苦", ""], beng6: ["病", ""], gau2: ["狗", "九/狗同音"], cat1: ["柒", "粤语粗俗语，七同音"],
  };
  const CANT_INI = ["gw", "kw", "ng", "b", "p", "m", "f", "d", "t", "n", "l", "g", "k", "h", "w", "z", "c", "s", "j"];
  function parseJyut(syl) {
    let s = (syl || "").trim().toLowerCase(), tone = "";
    if (/\d$/.test(s)) { tone = s.slice(-1); s = s.slice(0, -1); }
    let ini = "";
    for (const x of CANT_INI) if (s.startsWith(x) && s.length > x.length) { ini = x; s = s.slice(x.length); break; }
    return { ini, fin: s, tone, syl: (syl || "").trim().toLowerCase() };
  }
  // P97 起 CANT_IDX 不再用于判分（近音那档已撤），只留给核查脚本按音节反查。
  const CANT_IDX = {};
  for (const k in CANT_TABOO) {
    const p = parseJyut(k);
    CANT_IDX[p.ini + "|" + p.fin] = { tone: p.tone, syl: k, word: CANT_TABOO[k][0], why: CANT_TABOO[k][1] };
  }
  // P97：只认「完全同音」（同声韵同调）。异调不判——粤语 6 个声调，异调即异词
  //（瑞 seoi6 / 衰 seoi1、秋 cau1 / 臭 cau3），实测那一档把 22 个名池字判成忌讳，
  //  其中 12 个是 S/A 层高分字（瑞·穗·珊·鸿·芙·秋），是系统性误伤，整档撤掉。
  function dialectHit(c) {
    if (!c._cs) return null;
    if (CANT_TABOO[c._cs]) return { pen: 0.5, word: CANT_TABOO[c._cs][0], kind: "同音", why: CANT_TABOO[c._cs][1] };
    return null;
  }
  /* ---- P98：这一批候选到底有没有踩到忌讳音 ----
     为什么加：P97 把「近音」整档撤掉之后，32 盘 753 个候选里撞音变 0 个。
     那个数是「留档样本」的，不是用户眼前这一批的。用户没理由相信任何区间，
     所以这里改成对**当前这批候选**现算：能撞的就名池那 10 个字，谁进来了、撞了哪条音，直接列出来。
     只读、不改分（分在 score() 里已经算过），只负责把「有没有踩到」变成看得见的一行字。 */
  /* P99：那 10 个字各自是谁——给结果区的折叠表用。
     只吐字段，不写文案：文案在 report.js，这样「说成什么」只有一处。
     没记由来的音节（fu2／gau2／beng6／cau3 的 why 是空串）如实给空，不替它编一句话。 */
  function tabooDetail() {
    const out = [];
    Object.keys(MAP).forEach(ch => {
      const c = MAP[ch];
      if (!c || !(c._dpen > 0)) return;
      const h = c._dhit || {};
      out.push({ ch: ch, syl: c._cs || "", word: h.word || "", why: h.why || "",
                 tier: c.l || "", taste: (c.t == null ? null : c.t), wx: c.w || "",
                 py: c.p || "", note: c.b || "", kx: c.kx, cn: c.cn });
    });
    out.sort((x, y) => (x.syl < y.syl ? -1 : x.syl > y.syl ? 1 : (x.ch < y.ch ? -1 : 1)));
    return out;
  }

  function tabooReach(list, wd) {
    const w = (wd == null) ? W_DEFAULT_DIALECT : Number(wd);
    const pool = [];
    Object.keys(MAP).forEach(ch => {
      const c = MAP[ch];
      if (c && c._dpen > 0) pool.push({ ch: ch, syl: c._cs || "", word: (c._dhit || {}).word || "" });
    });
    const hits = [];
    (list || []).forEach(it => {
      if (it && it.cantHit && it.cantHit.length) {
        hits.push({ name: it.name, cant: it.cant, hit: it.cantHit.slice(0, 2) });
      }
    });
    pool.sort((x, y) => (x.syl < y.syl ? -1 : x.syl > y.syl ? 1 : (x.ch < y.ch ? -1 : 1)));
    return { wd: w, N: (list || []).length, hits: hits, pool: pool };
  }

  const UNDIRECT = 0.15;          // 「无定向」字的中性权：不违背喜用，但不能单靠它撑起一个名
  const TONE = { "ā": 1, "á": 2, "ǎ": 3, "à": 4, "ē": 1, "é": 2, "ě": 3, "è": 4, "ī": 1, "í": 2, "ǐ": 3, "ì": 4, "ō": 1, "ó": 2, "ǒ": 3, "ò": 4, "ū": 1, "ú": 2, "ǔ": 3, "ù": 4, "ǖ": 1, "ǘ": 2, "ǚ": 3, "ǜ": 4, "ń": 2, "ň": 3 };
  const INIT = { b: 1, p: 1, m: 1, f: 1, d: 1, t: 1, n: 1, l: 1, g: 1, k: 1, h: 1, j: 1, q: 1, x: 1, zh: 1, ch: 1, sh: 1, r: 1, z: 1, c: 1, s: 1 };

  function toneOf(py) { for (const ch of py || "") if (TONE[ch]) return TONE[ch]; return 0; }
  function basePinyin(py) {
    return py ? py.toLowerCase().replace(/[üǖǘǚǜ]/g, "v").normalize("NFD").replace(/[\u0300-\u036f]/g, "") : "";
  }
  function splitBase(b) {
    let ini = "";
    for (const k of ["zh", "ch", "sh"]) if (b.startsWith(k)) { ini = k; break; }
    if (!ini && INIT[b[0]]) ini = b[0];
    return { ini, fin: b.slice(ini.length) };
  }
  function shuli(n) { return ["水", "木", "木", "火", "火", "土", "土", "金", "金", "水"][n % 10]; }
  function r2(x) { return Math.round(x * 100) / 100; }

  /* ---------- 预计算（1,223 字，一次） ---------- */
  const MAP = {};
  // P42：姓氏笔画要连 _kx/_cn 一起给——wuge() 取的是 _kx/_cn，此前只给了 kx/cn，
  // 取不到就落到 `|| 10` 兜底，于是「所有姓氏一律按 10 画算」，天/人/总格与三才全错。
  Object.keys(DATA.surnameChar || {}).forEach(ch => {
    const [kx, cn] = DATA.surnameChar[ch];
    MAP[ch] = { kx, cn, _kx: kx || 10, _cn: cn || 10 };
  });
  DATA.chars.forEach(c => { MAP[c.c] = Object.assign({}, MAP[c.c] || {}, c); });


  DATA.chars.forEach(enrich);
  // P43：MAP 里的副本是在 enrich 之前拷的，缺 _kx/_cn/_b 等预计算字段——
  // 凡按「字」查 MAP 取笔画的路径（如 APP.wuge）都会落进 `|| 10` 兜底。回填一次，让副本与原件同步。
  DATA.chars.forEach(c => { if (MAP[c.c]) Object.assign(MAP[c.c], c); });
  const CH = {};
  DATA.chars.forEach(c => { CH[c.c] = c; });   // 生成用的原始对象（MAP 里的是精简副本，没有预计算字段）

  /* ---------- 辈分字备用表（P19）：名池外 23 个经典辈分字 ---------- */
  const GENX = {};
  Object.keys(DATA.genEx || {}).forEach(ch => {
    const a = DATA.genEx[ch];
    GENX[ch] = { c: ch, p: a[0], w: a[1], g: a[2], kx: a[3], cn: a[4], f: a[5], s: a[6],
                 y: a[7], v: a[8], j: a[9], b: a[10], t: a[11] == null ? 2 : a[11], l: "G", sh: a[12] };
  });
  function enrich(c) {
    c._b = basePinyin(c.p);
    const sp = splitBase(c._b);
    c._ini = sp.ini; c._fin = sp.fin; c._tone = toneOf(c.p);
    c._q = CONF_Q[c.g] !== undefined ? CONF_Q[c.g] : 0.5;
    c._tn = ((c.t || 3) - 1) / 4;
    c._con = comfortOf(c.s == null ? 0.6 : c.s);
    c._kx = c.kx || 10; c._cn = c.cn || 10;
    const jp = parseJyut(c.j);
    c._cs = jp.syl; c._ci = jp.ini; c._cf = jp.fin; c._ct = jp.tone;
    // P43：双路校验要比「音韵五行 vs 字义五行」。此前拿 c.y（义类，如「水部·其它」）跟五行比，
    // 两个字符串永不相等 → 双路一致率恒 0，那一项 0.10 的加分从来没生效过。现在用导出新增的 vw。
    c._dual = (c.vw && c.w && c.w !== "无定向") ? (c.vw === c.w ? 1 : 0) : -1;
    const dh = dialectHit(c);
    c._dhit = dh; c._dpen = dh ? dh.pen : 0;
    return c;
  }
  Object.keys(GENX).forEach(ch => enrich(GENX[ch]));
  // 辈分备用字（名池外 23 字）要能查全字段：姓氏占位符只有 {kx,cn}，会让详情里拼音/粤拼/音韵变成 undefined
  Object.keys(GENX).forEach(ch => { MAP[ch] = Object.assign({}, MAP[ch] || {}, GENX[ch]); });

  const SUR = {};
  Object.keys(DATA.surnames).forEach(s => {
    const py = (DATA.surnameBase || {})[s] || basePinyin((DATA.surnamePy || {})[s] || "");
    const sp = splitBase(basePinyin(py));
    SUR[s] = { kxcn: DATA.surnames[s], base: py ? basePinyin(py) : "", ini: sp.ini, fin: sp.fin, tone: toneOf((DATA.surnamePy || {})[s] || DATA.surnameBase[s] || "") };
  });
  const SURPY_KEYS = new Set(Object.keys(DATA.surnamePy || {}));

  function surnameBase(surname) {
    if (DATA.surnameBase && DATA.surnameBase[surname]) return DATA.surnameBase[surname];
    if (DATA.surnamePy && DATA.surnamePy[surname]) return basePinyin(DATA.surnamePy[surname]);
    if (SURPY_KEYS.has(surname)) return basePinyin(DATA.surnamePy[surname]);
    return "";
  }
  function homophone(joinedBase) {
    for (const bad in DATA.taboo) if (joinedBase.includes(bad)) return DATA.taboo[bad];
    return null;
  }

  /* ---------- 五格 / 三才 ---------- */
  function wuge(surname, given, mode) {
    const key = mode === "kx" ? "_kx" : "_cn";
    const st = ch => (MAP[ch] ? (MAP[ch][key] || 10) : 10);
    const comp = surname.length === 2;
    const s1 = comp ? st(surname[0]) : 0;
    const s2 = st(surname[comp ? 1 : 0]);
    const g = [...given].map(st);
    return {
      天格: comp ? s1 + s2 : s2 + 1,
      人格: s2 + (g[0] || 0),
      地格: g.length >= 2 ? g[0] + g[1] : (g[0] || 0) + 1,
      // P85：单名的外格按传统口径（单姓单名＝2、复姓单名＝姓首+1）；双名仍是「末字+1／末字+姓首」
      外格: g.length >= 2 ? (comp ? g[g.length - 1] + s1 : g[g.length - 1] + 1) : (comp ? s1 + 1 : 2),
      总格: (comp ? s1 + s2 : s2) + g.reduce((a, b) => a + b, 0),
    };
  }
  function sancaiOf(w) {
    const a = shuli(w.天格), b = shuli(w.人格), c = shuli(w.地格);
    let s = 0.5;
    const pair = (x, y) => { if (SHENG[x] === y || SHENG[y] === x) s += 0.25; else if (KE[x] === y || KE[y] === x) s -= 0.25; };
    pair(a, b); pair(b, c);
    return { sancai: a + b + c, score: Math.max(0, Math.min(1, s)) };
  }

  function normWeights(py) {
    const out = {};
    ["木", "火", "土", "金", "水"].forEach(w => {
      const v = (py.weights && py.weights[w] !== undefined) ? py.weights[w] : 0.3;
      out[w] = Math.max(-1, Math.min(1, (v - 0.3) / 0.7));
    });
    return out;
  }

  /* ---------- 打分 ---------- */
  const uni3 = (a, b, c) => ((a === b && b === c) ? 1 / 3 : (a === b || b === c || a === c ? 2 / 3 : 1));
  const uni2 = (a, b) => (a === b ? 0.5 : 1);

  /* ---------- P103：并列名次 ----------
     为什么要有：P102 实测过，32 盘里 50.3% 的名字换口径后总分一分不差，
     前 10 名平均有 1.6 处同分并列、整张榜前 10 的跨度中位只有 0.028。
     在这种榜上把 1、2、3 印出来，等于给「第 3 名比第 7 名好」发了一张不存在的证书。
     所以：分差 < TIE_BAND（=口径误差带 0.003）视为同一档，同档共享名次（1、1、1、4…）。
     这不是四舍五入、不改任何分数，只改「怎么编号」。 */
  const TIE_BAND = 0.003;
  function tieIndex(list) {
    const n = list.length, out = new Array(n);
    let rank = 1, anchor = null;
    for (let i = 0; i < n; i++) {
      const t = Number(list[i].total);
      if (anchor === null || Math.abs(t - anchor) >= TIE_BAND) { rank = i + 1; anchor = t; }
      out[i] = { rank: rank, tieN: 0, gap: null };
    }
    const cnt = {};
    out.forEach(o => { cnt[o.rank] = (cnt[o.rank] || 0) + 1; });
    out.forEach((o, i) => {
      o.tieN = cnt[o.rank];
      o.gap = i + 1 < n ? Math.max(0, Number(list[i].total) - Number(list[i + 1].total)) : null;
    });
    return out;
  }
  /* 一句话说明这一档有几个、差多少——放在表下，别让人自己数 */
  function tieNote(list, ti) {
    if (!list || !list.length) return "";
    const tiers = new Set(ti.map(o => o.rank)).size;
    const tied = ti.filter(o => o.tieN > 1).length;
    if (!tied) return "本表 " + list.length + " 个名字分差都 ≥ " + TIE_BAND + "，名次没有并列。";
    const worst = ti.reduce((a, b) => (b.tieN > a.tieN ? b : a), ti[0]);
    return "本表 " + list.length + " 个名字落在 <b>" + tiers + "</b> 档里，其中 <b>" + tied + "</b> 个处在并列档（最多一档 " + worst.tieN + " 个）。" +
      "分差小于 <b>" + TIE_BAND + "</b>（口径误差带）视为并列、共享名次——<b>并列的名字之间没有先后</b>，别把编号当成质量差。";
  }

  /* ---------- P104：档内比较器 ----------
     为什么要有：并列档里的名字总分差不到 0.003，总分已经分不出高下。
     那决定权就该交给**总分故意不算**的那些维度：同名量级、粤语撞音、已知坑、
     顺口明细、字义依据强度、以及「换个笔画口径它还稳不稳」。
     这一步不加任何新算法、不产生新分数——只把已有字段按「档内两三个名字怎么挑」重新排。 */
  /* 名字层的同名区间：优先用生成时算好的 s.iv（它才带名字之间的差别）；
     没有才回退 ivOf（姓氏+年龄段的基准，三个名字常常一模一样）。
     P107 才发现：tieRows 一直用的是后者，于是卡上「同名/年」永远三格相同——
     一行永远相同的行摆在表里，比没有这一行更糟。 */
  function ivOfName(s, sur) {
    if (s && s.iv && s.iv.year) return s.iv;
    return ivOf(s, sur);
  }

  /* ---------- P104/P105：档内比较的数据层 ----------
     一处算、两处用：宽表（生成页）与比较卡（A5 一张）必须同源。
     否则「屏幕上说三个一样、纸卡上却有差别」这种自相矛盾一定会出现——
     这也是 P105 把 P104 拆成 tieRows + 两个渲染器的唯一理由。 */
  /* ---------- P107：勾选结论要能被带走 ----------
     尴尬很具体：爸妈在卡上勾了几条、得出一段结论，但那句话只活在那个浏览器窗口里。
     所以两件事：
       ① tieSay(M, on) 把「勾哪几条 → 一段话」抽成**一个纯函数**，比较卡和只读页共用同一份源码
          （经 APP.tieSaySrc 内联），否则「同一组勾选在两个地方得出两种话」一定会发生；
       ② tieCode/tieParse 用 NZ2 短码把**重算所需的最小数据**带走——不是把结论截图发过去，
          而是让对方那边自己算出来，所以码很小、也不需要后端。 */
  function tieSay(M, on) {
    M = M || []; on = on || [];
    const N = M.length, CN = ["", "", "两个", "三个", "四个", "五个"];
    if (N < 2) return '<p class="hint">这一档凑不出两个名字，没什么可比的。</p>';
    const nm = v => "<b>" + v.n + "</b>";
    const ns = arr => arr.map(nm).join("、");
    // 注意：这里比的是**名字**，不是对象——拿对象去 indexOf 一个字符串数组，结果永远是「全员不占优」
    const restOf = names => M.filter(m => names.indexOf(m.n) < 0).map(m => m.n);
    const DIM = {
      k_st: () => {
        const mn = Math.min.apply(null, M.map(m => m.st));
        const w = M.filter(m => m.st === mn);
        if (w.length === N) return null;
        return [w, "简体笔画最少（" + mn + " 画；其余 " + M.filter(m => m.st !== mn).map(m => m.st).join("、") + " 画）。只数笔画，不含生僻字判断"];
      },
      k_ph: () => {
        const mx = Math.max.apply(null, M.map(m => m.ph));
        const w = M.filter(m => m.ph === mx);
        if (w.length === N) return null;
        return [w, "最高 " + mx.toFixed(2) + "（其余 " + M.filter(m => m.ph !== mx).map(m => m.ph.toFixed(2)).join("、") + "）"];
      },
      k_cant: () => {
        const mn = Math.min.apply(null, M.map(m => m.cant));
        if (mn === 2) return [null, "几个都有粤语忌讳命中，这一条分不出来（只能自己听）"];
        const w = M.filter(m => m.cant === mn);
        if (w.length === N) return null;
        return [w, mn === 0 ? "粤拼上最干净（没有忌音、也没有两字同收）" : "粤语上最不撞耳（另几个一个字有同收或忌音）"];
      },
      k_cn: () => {
        const vals = M.map(m => (m.cn == null ? 999 : m.cn));
        const mn = Math.min.apply(null, vals);
        if (mn === 999) return [null, "这一档拿不到换口径的数，这一条不下结论"];
        const w = M.filter((m, i) => vals[i] === mn);
        if (w.length === N) return null;
        return [w, mn === 0 ? "换成简体笔画那一套算法，分数一分不动（最稳）" : "换成简体笔画口径后动得最少（" + mn.toFixed(3) + "）"];
      },
      k_dup: () => {
        if (M.some(m => m.dup == null)) return [null, "同名量缺一侧数据，这一条不下结论"];
        const mn = Math.min.apply(null, M.map(m => m.dup));
        const w = M.filter(m => m.dup === mn);
        if (w.length === N) return null;
        return [w, "同名最少（区间中点 " + mn.toFixed(2) + "，其余 " + M.filter(m => m.dup !== mn).map(m => m.dup.toFixed(2)).join("、") + "）"];
      },
      k_cl: () => {
        const mn = Math.min.apply(null, M.map(m => m.cl));
        const w = M.filter(m => m.cl === mn);
        if (w.length === N) return null;
        return [w, mn === 0 ? "没有连读上的别扭" : "连读提示最少"];
      },
      k_pit: () => {
        const mn = Math.min.apply(null, M.map(m => m.pit));
        const w = M.filter(m => m.pit === mn);
        if (w.length === N) return null;
        return [w, mn === 0 ? "没有记录在案的坑" : "记录在案的坑最少"];
      },
      k_g: () => {
        const mx = Math.max.apply(null, M.map(m => m.g));
        const w = M.filter(m => m.g === mx);
        if (w.length === N) return null;
        return [w, "字义依据最硬（" + ["D", "C", "B", "A"][mx] + " 档）"];
      },
      k_el: () => {
        const mx = Math.max.apply(null, M.map(m => m.el));
        const w = M.filter(m => m.el === mx);
        if (w.length === N) return null;
        return [w, "贴喜用最紧（" + mx.toFixed(2) + "）"];
      },
    };
    const LB = { k_st: "好写好认", k_ph: "念着顺", k_cant: "粤语不撞耳", k_cn: "换个算法也稳",
      k_dup: "不重名", k_cl: "连读不别扭", k_pit: "没有已知的坑", k_g: "字义有据", k_el: "合五行" };
    const ON = on.filter(k => DIM[k]);
    if (!ON.length) return '<p class="hint">还没勾：那就先念三遍，看哪个顺嘴。</p>';
    const win = {}, picks = [];
    M.forEach(m => { win[m.n] = 0; });
    let lines = "", ties = 0;
    ON.forEach(k => {
      const r = DIM[k]();
      if (!r) { lines += "<p>· <b>" + LB[k] + "</b>：" + CN[N] + "一样，这一条分不出来。</p>"; ties++; return; }
      if (!r[0]) { lines += "<p>· <b>" + LB[k] + "</b>：" + r[1] + "。</p>"; ties++; return; }
      r[0].forEach(m => { win[m.n]++; });
      picks.push({ lb: LB[k], w: r[0].map(m => m.n) });
      const rest = restOf(r[0].map(m => m.n));
      lines += "<p>· <b>" + LB[k] + "</b>：" + ns(r[0]) + (r[0].length > 1 ? " 并列" : "") + " —— " + r[1] +
        (rest.length ? "；" + rest.join("、") + " 在这条上不占优" : "") + "。</p>";
    });
    const mx = Math.max.apply(null, M.map(m => win[m.n]));
    const top = M.filter(m => win[m.n] === mx).map(m => m.n);
    let html = lines;
    if (mx === 0) {
      html += "<p>你勾的这几条，没有一条把名字分开——那就回到表里看那几行真差别，或者干脆按眼缘。</p>";
    } else if (top.length === M.length) {
      if (picks.length >= 2) {
        html += "<p>没有哪个名字全占：" + picks.map(p => "「" + p.lb + "」" + p.w.join("、")).join("；") +
          "。<b>这不是打平，是各有各的好</b>——挑哪个，就看这里面哪个是你们最不能失去的。</p>";
      } else {
        html += "<p>打平：" + CN[N] + "各占 " + mx + " 条。你勾的这几条没能把它们分开，得换一条更在意的。</p>";
      }
    } else if (top.length > 1) {
      html += "<p>" + top.join("、") + " 各占 " + mx + " 条，其余少——<b>不是谁更好，是你勾的这几条它们更贴</b>。</p>";
    } else {
      html += "<p>你勾的这几条里，<b>" + top[0] + "</b> 占 " + mx + " 条、其余 " +
        M.filter(m => m.n !== top[0]).map(m => m.n + " 占 " + win[m.n] + " 条").join("、") + "。</p>";
    }
    if (ties > 0) html += '<p class="hint">标了「分不出来」的那几条，是这一档里本来就没有差别——别在那儿找区别。</p>';
    html += '<p class="hint"><b>占得多，不等于更好。</b>这只是把你勾的几条摊开；表里那几行的代价还在，得一起看。选哪个还是你们的事。</p>';
    return html;
  }
  const TIE_KEYS = ["k_st", "k_ph", "k_cant", "k_cn", "k_dup", "k_cl", "k_pit", "k_g", "k_el"]
    .filter(k => k !== "k_cn");   // k_cn 只在有 cnCtx 时才出现在选项里，不算固定键

  function _tieB64(s) { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
  function _tieUnb64(s) { return decodeURIComponent(escape(atob(s.replace(/-/g, "+").replace(/_/g, "/")))); }
  function _tieChk(s) { let h = 11; for (const c of s) h = (h * 37 + c.charCodeAt(0)) % 1296; return h.toString(36).padStart(2, "0"); }

  /** 一档人勾出来的东西 → 短码。只带「重算结论所需的最小数据」，不带分数、不带报告。 */
  /* P108：码要有寿命。一家人讨论半个月很正常，引擎却一直在改——
     一张不带日期的码，隔了半个月还在传，看到的人没法知道「这数是不是现在的数」。
     所以签发时自动钉上日期（YYMMDD，六位、够用、不占地方）。 */
  const TIE_STALE_DAYS = 7;          // 7 天是助手定的提醒线，不是行业标准；超了只提示，不拦
  function _tieToday() {
    const d = new Date(), p = n => ("0" + n).slice(-2);
    return String(d.getFullYear()).slice(2) + p(d.getMonth() + 1) + p(d.getDate());
  }
  /* 今天距签发日几天。格式不对、或算不出来，返回 null（不假装知道）。 */
  function _tieDays(x) {
    const m = /^(\d{2})(\d{2})(\d{2})$/.exec(String(x || ""));
    if (!m) return null;
    const y = 2000 + +m[1], mo = +m[2] - 1, dd = +m[3];
    if (mo < 0 || mo > 11 || dd < 1 || dd > 31) return null;
    const t = new Date(y, mo, dd);
    if (isNaN(t.getTime())) return null;
    const n = new Date();
    return Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - t) / 86400000);
  }
  function tieCode(p) {
    p = Object.assign({}, p);
    if (!p.x) p.x = _tieToday();     // 旧调用方不必改：没给日期就按今天钉
    /* P111：可选的「我是谁」。不是必填——不填时码和以前一模一样（老码也都还能开），
       填了对方扫开就知道这张纸是谁打的，三个人围一张桌子也不会认错。
       清洗放在这里而不是调用方：空白、全角空格、超长、空串都在一处收口。 */
    if (p.f != null) {
      p.f = String(p.f).replace(/[\s\u3000]+/g, "").slice(0, 6);
      if (!p.f) delete p.f;
    }
    /* P116：这摊事是给谁挑的（w = whom）。一家人同时谈两摊事时用来分开；
       不填就不写字段——纸上是手写留白。号（tieNo）**不看 w**：内容没变，就不该换号。 */
    if (p.w != null) {
      p.w = String(p.w).replace(/[\s\u3000]+/g, "").slice(0, 6);
      if (!p.w) delete p.w;
    }
    /* P119：这张纸后来被改过（ch = change，cd = change date）。
       纸是记录，「改主意」也是记录的一部分——不写下来，下一个人看到的还是原样，
       改过的事只活在聊天记录里。它**不进号**（号是「同一批名字与勾选」，改主意没换名字），
       也**不改任何数**（改的是主意，不是算出来的分数）。 */
    if (p.ch != null) {
      p.ch = String(p.ch).replace(/[\s\u3000]+/g, " ").trim().slice(0, 20);
      if (!p.ch) { delete p.ch; delete p.cd; }
      else {
        const cd = String(p.cd == null ? "" : p.cd).replace(/[^0-9]/g, "");
        p.cd = /^\d{6}$/.test(cd) ? cd : _tieToday();
      }
    } else { delete p.cd; }
    /* P124：把「说到哪一步」带上纸（sp = step，sd = step date）。
       这一格本来是「我自己记的」，只在浏览器里；写进码，才跟得上纸、到得了对面。
       两条硬规矩：①不进号（号是同一批名字与勾选，人走到哪一步跟名字无关）；
       ②不改任何数，也不冒充机器判断——页面上永远标成「他说的，机器没验过」。
       只收 1—3：0（还没问）等于「没有这一格」，不占码。sd 只能是 6 位数字，垃圾值丢；
       没有 sp 的 sd 没有意义，一并丢。 */
    if (p.sp != null) {
      const sp = parseInt(p.sp, 10);
      if (sp >= 1 && sp <= 3) p.sp = sp; else delete p.sp;
    }
    if (!p.sp) delete p.sd;
    else {
      const sd = String(p.sd == null ? "" : p.sd).replace(/[^0-9]/g, "");
      p.sd = /^\d{6}$/.test(sd) ? sd : _tieToday();
    }
    /* P113：第几轮（rd = round）。1 是默认，不写进码（老码都没有）——只有真要接上一张纸时才需要。
       注意字段名不能用 t：t 是名字表，占着。上限 99：一轮谈一个月也够谈八年。
       传进来的 rd 若是垃圾（数组、NaN、0、负数），一律当「没有」。 */
    if (p.rd != null) {
      const rd = parseInt(p.rd, 10);
      if (!isFinite(rd) || rd <= 1) delete p.rd;
      else p.rd = Math.min(99, rd);
    }
    const body = _tieB64(JSON.stringify(p));
    return "NZ2." + body + "." + _tieChk(body);
  }
  /* 源码外带：比较卡和只读页都要在**没有 APP 的环境**里算出同一段话，
     所以把函数本体当字符串导出、由各处内联——不是复制粘贴两份逻辑，是同一份源码。 */
  let TIE_SRC = null;
  function tieSrc() {
    if (!TIE_SRC) TIE_SRC = [tieSay, _tieB64, _tieUnb64, _tieChk, _tieToday, _tieDays, tieCode, tieParse, tieNo]
      .map(f => f.toString()).join("\n")
      + "\nconst TIE_STALE_DAYS = " + TIE_STALE_DAYS + ";";
    return TIE_SRC;
  }

  /* P115：一张纸的号。它不是轮次、不是名次，是「哪一摊事」——
     同一批名字、同一批勾选，不管谈第几轮、不管哪天打，号都一样；
     名字或勾选一变，号就变。所以两张纸对号，就是在问「这是不是同一件事的续页」。
     ④位 Crockford Base32（去掉 I L O U，人念得出、抄得对）；FNV-1a 32 位，纯 JS，无依赖、跨浏览器一致。 */
  function tieNo(p) {
    /* 字母表放在函数里：tieSrc() 只外带函数体，外部常量带不过去，带上就会变成「页面里 tieNo 直接抛错」 */
    const NB = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    if (!p) return "";
    const str = [p.s || "", p.d || "", p.r == null ? "" : p.r, p.n == null ? "" : p.n,
                 (p.t || []).map(x => (x && x.n) || "").join(","),
                 (p.k || []).slice().sort().join(","),
                 p.f || ""].join("|");
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = (h + (h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24)) >>> 0;   // ×16777619，避开精度丢失
    }
    let out = "";
    for (let i = 0; i < 4; i++) { out += NB[h & 31]; h = h >>> 5; }
    return out;
  }

  function tieParse(code) {
    const m = /^NZ2\.([A-Za-z0-9\-_]+)\.([0-9a-z]{2})$/.exec((code || "").trim());
    if (!m) return null;
    if (_tieChk(m[1]) !== m[2]) return null;
    try { return JSON.parse(_tieUnb64(m[1])); } catch (e) { return null; }
  }

  function tieRows(list, i, o) {
    o = o || {};
    const ti = tieIndex(list);
    const rank = ti[i].rank;
    const idx = [];
    for (let k = 0; k < ti.length; k++) if (ti[k].rank === rank) idx.push(k);
    const items = idx.map(k => list[k]);
    const sur = o.surname || "";
    const R = { rank: rank, n: items.length, items: items, rows: [], same: 0, all: 0, cn: !!o.cnCtx };
    if (items.length < 2) return R;
    const fmtD = iv => {                      // 档内比较用两位小数：这里要让人看见「宽窄」，不是看见「约」
      if (!iv) return "—";
      const y = iv.year || [0, 0];
      return (+y[0]).toFixed(2) + "—" + (+y[1]).toFixed(2);
    };
    const strip = h => String(h).replace(/<[^>]*>/g, "").replace(/／/g, "|").trim();
    const push = (label, note, noScore, fn, sfn, kfn) => {
      const html = items.map(fn), short = items.map((s, k) => (sfn ? sfn(s, k) : strip(html[k])));
      // same 默认按显示文本比；五行这种「同一组、只是顺序不同」的要自带 key，否则会被当成有差别
      const keys = kfn ? items.map(kfn) : html.map(strip);
      const same = keys.every(v => v === keys[0]);
      R.all++; if (same) R.same++;
      R.rows.push({ label: label, note: note, noScore: !!noScore, html: html, short: short, same: same });
    };
    /* 粤拼去声调后的韵尾：这是听觉上的收口，不是打分项 */
    const _tail = j => {
      const t = String(j || "").replace(/[0-9]/g, "");
      if (/ng$/.test(t)) return "ng";
      const m = t.slice(-1);
      return /[aeiouy]$/.test(m) ? m : (t.slice(-1) || "");
    };
    R.tail = _tail;

    push("总分", "同档内差 <" + TIE_BAND + "，<b>无意义</b>", false,
      s => `<span style="font-variant-numeric:tabular-nums">${s.total.toFixed(3)}</span>`,
      s => s.total.toFixed(3));
    push("字义五行", "打分地基；同一组五行只是顺序不同，算<b>一样</b>（「无定向」＝判不了，不是判定了）", false, s => {
      const cs = [...(s.given || "")].map(c => MAP[c] || {});
      return cs.map(c => c.w === "无定向" ? '<span style="color:#8b95a6">无定向</span>' : esc5(c.w)).join("／");
    }, s => [...(s.given || "")].map(c => (MAP[c] || {}).w || "—").join("/"),
    s => [...(s.given || "")].map(c => (MAP[c] || {}).w || "—").sort().join("+"));
    push("喜用契合", "这一项已算进总分，摆出来是让人看见它有多接近", false, s => {
      const p = s.parts || {};
      return `契合 <b>${(+p.element || 0).toFixed(2)}</b><br><span class="mini">覆盖 ${(+p.coverage || 0).toFixed(2)}</span>`;
    }, s => {
      const p = s.parts || {};
      return (+p.element || 0).toFixed(2) + " · 覆盖 " + (+p.coverage || 0).toFixed(2);
    });
    push("同名/年", "<b>不参与打分</b>（每千人·两位小数，别处取一位；这里要看宽窄）", true,
      s => fmtD(ivOfName(s, sur)), s => fmtD(ivOfName(s, sur)));
    push("顺口", "已计入，但明细能看出是「哪一条在撑分」", false, s => {
      const eu = s.euph || {};
      const notes = (eu.notes || []).slice(0, 2).join("；");
      return `<b>${(+eu.score || 0).toFixed(2)}</b><br><span class="mini">${esc5(notes || "无特别加减")}</span>`;
    }, s => {
      const eu = s.euph || {};
      const n0 = (eu.notes || [])[0] || "无特别加减";
      return (+eu.score || 0).toFixed(2) + "（" + n0.replace(/^[+−-][0-9.]+ ?/, "") + "）";
    });
    push("连读", "<b>不参与打分</b>，只提示", true,
      s => (s.cl && s.cl.length) ? `<span style="color:#a2540a">${esc5(s.cl.join("；"))}</span>` : '<span class="mini">无</span>',
      s => (s.cl && s.cl.length) ? s.cl.join("；") : "无");
    push("粤语", "<b>不参与打分</b>（权重为 0 时整项不查）", true, s => {
      const c = (s.cant || []).join("／") || "—";
      const hit = (s.cantHit || []).length ? `<br><span style="color:#a2540a">忌讳命中：${esc5(s.cantHit.join("、"))}</span>` : "";
      const cs = (s.cant || []).filter(Boolean);
      const same = cs.length === 2 && _tail(cs[0]) === _tail(cs[1])
        ? `<br><span class="mini" style="color:#3145a5">两字同收 -${_tail(cs[0])}</span>` : "";
      return esc5(c) + hit + same;
    }, s => {
      const c = (s.cant || []).join("/") || "—";
      const cs = (s.cant || []).filter(Boolean);
      const tail = (cs.length === 2 && _tail(cs[0]) === _tail(cs[1])) ? " · 同收 -" + _tail(cs[0]) : "";
      const hit = (s.cantHit || []).length ? " · 忌音 " + s.cantHit.join("、") : "";
      return c + tail + hit;
    });
    push("已知坑", "<b>不参与打分</b>（判不了就不假装判得了）", true, s => {
      const p = (typeof knownPit === "function") ? knownPit(sur, s.given || "") : "";
      return p ? `<span style="color:#a2540a">${esc5(p.word || p.key || "有")}</span>` : '<span class="mini">无记录</span>';
    }, s => {
      const p = (typeof knownPit === "function") ? knownPit(sur, s.given || "") : "";
      return p ? (p.word || p.key || "有") : "无记录";
    });
    push("依据强度", "字义依据的置信档，A 到 D", false, s => {
      const cs = [...(s.given || "")].map(c => (MAP[c] || {}).g || "—");
      return cs.map(g => `<span class="mini">${esc5(g)}</span>`).join("／");
    }, s => [...(s.given || "")].map(c => (MAP[c] || {}).g || "—").join("/"));
    if (o.cnCtx && typeof scoreOne === "function") {
      const _cn = {};
      items.forEach((s, k) => {
        const a = MAP[(s.given || "")[0]], b = MAP[(s.given || "")[1]];
        _cn[k] = (a && b) ? scoreOne(sur, a, b, o.cnCtx) : null;
      });
      push("换简体口径", "P102 实测：主榜一半名字换口径分数不变，但名次会动", false, (s, k) => {
        const r2 = _cn[k];
        if (!r2) return "—";
        const dt = r2.total - s.total;
        const arrow = Math.abs(dt) < TIE_BAND ? '<span class="mini">不变</span>'
          : `<b style="color:${dt > 0 ? "#1a7f37" : "#a2540a"}">${dt > 0 ? "+" : ""}${dt.toFixed(3)}</b>`;
        return `<span style="font-variant-numeric:tabular-nums">${r2.total.toFixed(3)}</span> ${arrow}`;
      }, (s, k) => {
        const r2 = _cn[k];
        if (!r2) return "—";
        const dt = r2.total - s.total;
        return r2.total.toFixed(3) + "（" + (Math.abs(dt) < TIE_BAND ? "不变" : (dt > 0 ? "+" : "") + dt.toFixed(3)) + "）";
      });
    }
    return R;
  }
  const esc5 = x => String(x == null ? "" : x).replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));

  function tieCompare(list, i, o) {
    o = o || {};
    const R = tieRows(list, i, o);
    if (R.n < 2) return "";
    const items = R.items;
    const head = `<tr><th style="text-align:left;background:#fafbfc;color:#6b7688">比什么</th>` +
      items.map(s => `<th style="background:#fafbfc"><b style="font-size:14px">${esc5(s.name)}</b></th>`).join("") + "</tr>";
    const rows = R.rows.map(r =>
      `<tr><th style="text-align:left;font-weight:600;color:#6b7688;background:#fafbfc;white-space:nowrap">${r.label}` +
      (r.same ? `<span class="mini" style="font-weight:400;color:#b3bcc9">（${R.n} 个一样）</span>` : "") +
      (r.note ? `<div style="font-weight:400;font-size:11px;color:#8b95a6">${r.note}</div>` : "") + "</th>" +
      r.html.map(v => `<td>${v}</td>`).join("") + "</tr>");
    return `<div class="tiebox" style="margin:8px 0 4px;border:1px solid #dfe6f2;border-radius:8px;overflow:hidden">` +
      `<div class="mini" style="padding:6px 10px;background:#f4f7fd;color:#3145a5">` +
      `第 <b>${R.rank}</b> 名这一档共 <b>${R.n}</b> 个名字，总分差 &lt; ${TIE_BAND} 分不出高下——下面只摆<b>总分故意不算</b>的那些维度。</div>` +
      `<div style="overflow-x:auto"><table style="width:100%;border-collapse:collapse;font-size:12.5px">` +
      `<thead>${head}</thead><tbody>${rows.join("")}</tbody></table></div>` +
      `<div class="mini" style="padding:6px 10px;color:#8b95a6">上面 <b>${R.all}</b> 行里，` +
      `<b>${R.same}</b> 行全档同值（已标「${R.n} 个一样」）——这几个人在能解释的维度上基本等价，` +
      `剩下的差别只在读音、方言收口和换口径后稳不稳。标「不参与打分」的几项，是这一档里唯一能真正分出差别的东西；` +
      `「总分」那一行请直接忽略。<b>最后决定还是你们的</b>——这些维度没有权重，也不该有。</div></div>`;
  }

  /* ---------- 顺口度（P18，与 naming/euphony.py 逐条同值） ----------
     只吃声母/韵母/声调：平仄曲线、同调、上声连读、收尾声调、双声叠韵、开口度、鼻音连缀 */
  const EU_BASE = 0.60, EU_OPEN = /[aoe]/;
  const _pz = t => (t === 1 || t === 2 ? 1 : 0);
  function euphN(T, I, F, n, notes) {
    const items = [];
    let sc = EU_BASE;
    const add = (d, t) => { sc += d; if (notes) items.push([t, Math.floor(d * 100 + 0.5) / 100]); };
    const known = [];
    for (let k = 0; k < n; k++) if (T[k]) known.push(T[k]);
    // 平仄
    const pairs = [];
    for (let k = 0; k < n - 1; k++) if (T[k] && T[k + 1]) pairs.push([T[k], T[k + 1]]);
    if (pairs.length) {
      let ch = 0;
      pairs.forEach(([x, y]) => { if (_pz(x) !== _pz(y)) ch++; });
      if (pairs.length === 2) add(ch === 2 ? 0.16 : (ch === 1 ? 0.06 : -0.20),
        ch === 2 ? "平仄全交替" : (ch === 1 ? "平仄一处相同" : "全名同平或同仄"));
      else add(ch ? 0.04 : -0.10, ch ? "平仄相间" : "平仄相同");
    }
    // 同调 / 上声连读
    const same = [];
    for (let k = 0; k < n - 1; k++) if (T[k] && T[k] === T[k + 1]) same.push([k, T[k]]);
    const allSame = known.length === 3 && known.every(x => x === known[0]);
    if (allSame) add(-0.08, "三字同调");
    else if (same.length) add(-0.07 * same.length, "相邻同调");
    const up = same.filter(x => x[1] === 3).length;
    if (up) add(-0.06 * up, "上声连读要变调");
    // 末字声调
    if (T[n - 1] === 4) add(0.06, "去声收尾，喊起来干脆");
    else if (T[n - 1] === 3) add(-0.05, "上声收尾，尾音容易被吞");
    // 双声 / 叠韵 / 同音节
    for (let k = 0; k < n - 1; k++) {
      const tag = k === 0 ? "姓与首字" : `第${k + 1}—${k + 2}字`;
      if (F[k] && I[k] === I[k + 1] && F[k] === F[k + 1]) { add(-0.25, tag + "同音节重复"); continue; }
      if (I[k] && I[k] === I[k + 1]) add(-0.09, tag + "双声");
      if (F[k] && F[k] === F[k + 1]) add(-0.09, tag + "叠韵");
    }
    // 开口度
    const fin = F[n - 1] || "";
    if (EU_OPEN.test(fin)) add(0.08, "开口收尾（含 -a/-o/-e），喊名字传得远");
    else if (/n$|ng$/.test(fin)) add(0.01, "鼻音收尾");
    else if (fin) add(-0.03, "细音收尾（-i/-u/-ü），气声偏弱");
    let allNasal = true;
    for (let k = 0; k < n; k++) if (!F[k] || !/n$|ng$/.test(F[k])) allNasal = false;
    if (allNasal) add(-0.05, "全名鼻音连缀");

    sc = Math.max(0, Math.min(1, sc));
    let pat = "";
    for (let k = 0; k < n; k++) pat += T[k] ? (_pz(T[k]) ? "平" : "仄") : "?";
    return { score: Math.floor(sc * 100 + 0.5) / 100, items, pattern: pat };
  }

  function shapeOf(surname, a, b, mode, favored) {
    const key = mode === "kx" ? "_kx" : "_cn";
    const comp = surname.length === 2;
    const st = ch => (MAP[ch] ? (MAP[ch][key] || 10) : 10);
    const s1 = comp ? st(surname[0]) : 0;
    const s2 = st(surname[comp ? 1 : 0]);
    const g1 = a[key], g2 = b ? b[key] : 0;
    // P85：b 为 null 时是「姓＋1 字」的单字名——地格＝名＋1、外格按传统（单姓 2／复姓 姓首+1）
    const w = b
      ? { 天格: comp ? s1 + s2 : s2 + 1, 人格: s2 + g1, 地格: g1 + g2, 外格: comp ? g2 + s1 : g2 + 1 }
      : { 天格: comp ? s1 + s2 : s2 + 1, 人格: s2 + g1, 地格: g1 + 1, 外格: comp ? s1 + 1 : 2 };
    w.总格 = (comp ? s1 + s2 : s2) + g1 + (b ? g2 : 0);
    const sc = sancaiOf(w);
    const renWx = shuli(w.人格);
    const bonus = favored.includes(renWx) ? 0.15 : 0;
    const score = Math.max(0, Math.min(1, sc.score + bonus));   // 基础分；双路一致的那 0.10 由 scoreOne 加
    // P43：字形分统一到引擎口径（三才生克为主 + 人格落喜用 0.15 + 音义双路一致 0.10×一致率）。
    // 网页此前用的是另一套 0.55/0.25/0.2（还带「平均笔画贴近 11」），同一个名字两边字形分不同。
    const dp = [a._dual, b ? b._dual : null].filter(x => x != null && x >= 0);
    const dualR = dp.length ? Math.round(dp.reduce((x, y) => x + y, 0) / dp.length * 100) / 100 : 0;
    return { w, sancai: sc.sancai, sancaiScore: sc.score, score, renWx, dual: dualR };
  }

  function idealWarm(wmap, c) {
    if (c.w === "无定向") return true;
    return (wmap[c.w] || 0) > 0;
  }

  // ---- 重名风险（P15）：U = 用字占比，按 2020 公安部姓名报告标定；只在界面提示，不参与打分 ----
  const SUR_SHARE = (typeof DATA !== "undefined" && DATA.surShare) || {};
  const BIRTHS = (typeof DATA !== "undefined" && DATA.births) || 9000000;
  const DUP_BOOST_K = 10000, DUP_BOOST_CAP = 45;
  /* P86：单字名 = q·U，q 是「单字名占全部名字的比例」——官方没有这个数，它是假设。
     与 naming/duplication.py 的 Q_SINGLE／Q_BAND 同源（由 data.js 的 meta.qSingle 带过来）。 */
  const QCFG = (typeof DATA !== "undefined" && DATA.qSingle) || { q: 0.06, band: [0.03, 0.11] };
  /* P88：q 从常数变成滑杆。范围只许落在 [Q_LO, Q_HI]——上界是 2021 年榜反推出来的（见页脚 79），
     下界是常识值。滑杆只能在这个带里动，界面不给「填一个自己喜欢的数」的自由，
     因为超出带就与官方数据冲突（上界）或没有依据（下界）。 */
  const Q_BAND = QCFG.band || [0.03, 0.11];
  const Q_LO = Q_BAND[0], Q_HI = Q_BAND[1];
  const Q_DEFAULT = QCFG.q;
  let Q_SINGLE = QCFG.q;
  function setSingleQ(v) {
    const x = Number(v);
    if (!isFinite(x)) return Q_SINGLE;
    Q_SINGLE = Math.min(Q_HI, Math.max(Q_LO, x));
    return Q_SINGLE;
  }
  function getSingleQ() { return Q_SINGLE; }
  /* P89：滑杆手边那句话——把「哪端有出处」放在拖动的位置，而不是只写在报告第 2 页。
     文案由常数生成，不手写数字：改了 Q_LO／Q_HI／Q_DEFAULT，三句一起跟着变。 */
  function qNoteText(v) {
    const f = x => x.toFixed(2);
    const x = Number(v);
    if (Math.abs(x - Q_HI) < 1e-9) return `<b>这是上界 ${f(Q_HI)}，有出处。</b>2021 年新生儿女/男 top10 共 20 个名字，里面一个单字名都没有；榜按人数排，所以 q 必须小于 9.1%（男）／10.5%（女）。<b>再往右就与官方数据冲突</b>，所以滑不动。`;
    if (Math.abs(x - Q_LO) < 1e-9) return `<b>这是下界 ${f(Q_LO)}，没有出处。</b>它只是常识值：单字名若都用冷字，人数永远低于榜单门槛，再大的 q 也不与数据冲突。<b>再往左就是纯猜</b>。`;
    if (Math.abs(x - Q_DEFAULT) < 1e-9) return `默认值 ${f(Q_DEFAULT)}，是我给的常识值（不是算出来的）。同名为默认的 1.00 倍。往右最多 ${f(Q_HI)}（<b>有出处</b>），往左最少 ${f(Q_LO)}（<b>无出处</b>）。`;
    return `同名人数是默认 ${f(Q_DEFAULT)} 的 <b>${(x / Q_DEFAULT).toFixed(2)} 倍</b>。右端 ${f(Q_HI)} <b>有出处</b>（2021 年榜无单字名反推），左端 ${f(Q_LO)} <b>无出处</b>（常识值）。`;
  }
  /* ---- P93 姓氏在粤语里的雷（只提示，不进分） ----
     为什么只提示：方言项查的是「名里的字」有没有撞忌讳音节，查不出「吴＋广德＝唔讲得」这种
     姓名连读的意思——那是语义，规则判不了。所以这里只交代「你的姓有这一层、已知的坑长什么样、
     这一层本工具查不出」，把判断交给用户自己的耳朵。未收录不等于安全。 */
  const SURCANT = (typeof DATA !== "undefined" && DATA.surCant) || {};
  function surCantNote(surname, short) {
    const r = SURCANT[(surname || "").trim()];
    if (!r) return "";
    if (short) return `姓「${r["姓"]}」＝粤语「${r["同音字"]}」（${r["读成"]}）。这一层是「姓＋名」连读的意思，` +
      `<b>本工具查不出</b>，请自己用粤语念一遍（详见报告）。`;
    const eg = r["例句"] ? `已知的坑：${r["例句"]}。` : "";
    return `姓「${r["姓"]}」粤语读 <b>${r["粤拼"]}</b>，与「${r["同音字"]}」（${r["读成"]}）同音。${eg}` +
      `这一层是「姓＋名」连读的意思，<b>本工具的方言项只查名里的字，查不出它</b>，请自己用粤语连读一遍。` +
      `<span style="color:#8b95a6">（有据可查的姓氏雷区共 ${(typeof DATA !== "undefined" && DATA.surCantRows) || 0} 个：` +
      `${Object.keys(SURCANT).join("、")}；不在表里不等于安全。）</span>`;
  }

  /* P95：文献里记下的具体坑，逐候选去撞一下。
     为什么值得做：P93 只说「你的姓有这一层」，P94 只数「几个字没查」——
     两者都还是**关于姓**的话，没有一句是关于**这个名字**的。
     而 sur_cant.csv 里记的是具体到字的名字（毕坚＝不坚、毕强＝不强）。
     把候选逐字比上去，就能说出「这 10 个里 k 个的前两个字，与文献记录的坑逐字相同」——
     这是唯一能落在这批名字上的、有出处的判断。
     口径（也是诚实的边界）：只判「候选的姓名以某个记录在案的坑开头」，
     所以它能抓 8/15 条真例（如「毕坚X＝不坚X」），抓不到要第三个音节才成话的
     （如「吴广」不是词，是「吴广德＝唔讲得」）。抓不到的部分不假装抓到。 */
  function _pitList(r) {
    const out = [];
    const eg = (r && r["例句"]) || "";
    eg.split(/[；;]/).forEach(seg => {
      const eq = seg.split("＝");
      if (!eq[1]) return;
      const lhs = (eq[0] || "").trim();
      if (!lhs) return;
      // 「莫财／莫才＝冇财冇才」这种一个等式列了两个写法，拆开都要算
      lhs.split(/[／/]/).forEach(one => {
        const t = (one || "").trim();
        if (!t) return;
        out.push({ key: t, whole: seg.trim(), rhs: eq[1].trim() });
      });
    });
    return out;
  }
  function knownPit(surname, name) {
    const sn = (surname || "").trim();
    const r = SURCANT[sn];
    if (!r) return "";
    const full = sn + (name || "");
    const pits = _pitList(r);
    for (let i = 0; i < pits.length; i++) {
      const p = pits[i];
      if (p.key.length <= sn.length) continue;         // 「米＝咪」只记了姓本身，不算这个名字的坑
      if (full.indexOf(p.key) === 0) return p;
    }
    return "";
  }
  /* 表里一共记了多少条「姓+名字」的坑（米＝咪 这种只记姓本身的不算）。
     这个数进文案，用来说清「记录在案的坑本来就少」——它是覆盖面，不是风险大小。 */
  function pitCount() {
    let n = 0;
    Object.keys(SURCANT).forEach(sn => {
      _pitList(SURCANT[sn]).forEach(p => { if (p.key.length > sn.length) n++; });
    });
    return n;
  }

  /* ---- P94 把「方言没查的那一层」变成可数的 ----
     为什么：P93 只把「姓＋名连读查不出」写成一句固定文案，用户读完仍不知道「我这批名字」
     有几个真踩在这层盲区上。P94 把它数出来：方言项实际查了几个字、几个字没查、
     候选里几个名字本身已经撞音。数字全部现算——不写字面量，换个盘/换个权重自动跟着变。
     口径（也是报告里那句话的依据）：
       · 总字数 = 候选数 × 姓字数 + Σ 每名名字字数
       · 实查 = 权重 > 0 ? Σ 名字字数 : 0（权重 0 时整项关闭，一个字都不查）
       · 未查 = 总字数 − 实查。权重 > 0 时未查的恰好是「每名的姓」，那正是连读语义所在。 */
  function dialBlind(list, surname, wd) {
    const arr = Array.isArray(list) ? list : [];
    const N = arr.length;
    const surLen = [...((surname || "").trim())].length;
    let nameChars = 0, hit = 0, pit = 0;
    arr.forEach(s => {
      const g = [...(s && s.given ? s.given : "")].length;
      nameChars += g;
      if (s && (s.cantHit || []).length) hit++;
      if (knownPit(surname, (s && s.given) || "")) pit++;
    });
    const total = N * surLen + nameChars;
    const checked = wd > 0 ? nameChars : 0;
    return { N: N, surLen: surLen, nameChars: nameChars, total: total,
             checked: checked, unchecked: total - checked, hit: hit, pit: pit,
             inTable: !!SURCANT[(surname || "").trim()],
             rows: (typeof DATA !== "undefined" && DATA.surCantRows) || 0,
             pits: pitCount() };
  }
  function blindText(list, surname, wd, terse) {
    const b = dialBlind(list, surname, wd);
    const sn = (surname || "").trim();
    if (!b.N) return "";
    if (!(wd > 0)) {
      return `方言项已关闭（权重 0）：这 <b>${b.N}</b> 个候选共 <b>${b.total}</b> 个字，` +
        `<b>一个都没查</b>——包括名里的字和姓。讲粤语的家庭，这一项此时等于没有。`;
    }
    /* terse：报告里紧跟在「姓氏本身也有雷」之后，那句已经讲过「只查名里的字、查不出」，
       再重复一遍就成了绕人。所以报告版只报数。 */
    let t = (terse ? "" : "方言项只查名里的字：") +
      `这 <b>${b.N}</b> 个候选共查了 <b>${b.checked}</b> 个字，` +
      `姓${b.surLen > 1 ? "（" + b.surLen + " 字）" : ""}另有 <b>${b.unchecked}</b> 个字没查` +
      (terse ? "（就是上面说的连读那一层）。" : "——那是「姓＋名连读」的意思，规则判不了。");
    t += b.hit > 0
      ? `这 ${b.N} 个里 <b>${b.hit} 个名字本身已撞忌讳音</b>（已扣分，见候选表「忌音」），` +
        `其余 ${b.N - b.hit} 个名字本身没问题。`
      : `这 ${b.N} 个名字本身都没撞单个字的忌讳音。`;
    /* P95：再进一步——文献里记下的**具体到字**的坑，这批名字撞上了几个。
       这是唯一一句能落在「这个名字」上、且有出处的判断。 */
    if (b.inTable) {
      t += b.pit > 0
        ? `另外这 ${b.N} 个里 <b>${b.pit} 个</b>的前几个字与文献记录的坑逐字相同（见卡片「已知坑」那一行）——` +
          `那几条不是我推的，是别人已经踩过、有报道记下来的。`
        : `这 ${b.N} 个一个都没撞上文献记录的具体坑；但表里这样的坑总共只有 ${b.pits} 条，` +
          `覆盖不到多少组合——<b>没撞上不等于安全</b>。`;
    }
    t += b.inTable
      ? `你的姓「${sn}」在 <b>${b.rows}</b> 个有据可查的雷区表内，所以这 <b>${b.N}</b> 个候选` +
        `<b>全部</b>带着这一层未判风险（一个都没躲过去）。`
      : `你的姓不在那 <b>${b.rows}</b> 个有据可查的雷区表内，但<b>不在表里不等于安全</b>——` +
        `这 ${b.N} 个候选同样没人替你念过。`;
    return t;
  }

  /* ---- P92 方言权重的「后果刻度」 ----
     为什么改：P91 证明这个旋钮唯一可解释的后果就是「撞忌讳音的名字掉几名」，而且可测。
     所以滑杆旁边不再显示一个 0.05 这样的裸数，而是显示它会让名字掉几名。
     数据来自 data.js 的 meta.dialSens（= work/p91/dial_sens.js 的实测留档，32 盘 757 候选），
     五个采样点之间线性插值；两端之外不外推（滑杆本来也到不了）。 */
  const DSENS = (typeof DATA !== "undefined" && DATA.dialSens) || null;
  function dialEff(wd) {
    if (!DSENS || !DSENS.wds || !DSENS.wds.length) return null;
    const xs = DSENS.wds, k = x => x.toFixed(2);
    const ys = xs.map(x => (DSENS.agg[k(x)] || {}));
    const x = Number(wd);
    if (!isFinite(x)) return null;
    if (x <= xs[0]) return { dropAvg: ys[0].dropAvg, dropMax: ys[0].dropMax, edge: "lo" };
    const last = xs.length - 1;
    if (x >= xs[last]) return { dropAvg: ys[last].dropAvg, dropMax: ys[last].dropMax, edge: "hi" };
    for (let i = 1; i <= last; i++) {
      if (x <= xs[i]) {
        const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
        return { dropAvg: ys[i - 1].dropAvg + t * (ys[i].dropAvg - ys[i - 1].dropAvg),
                 dropMax: Math.round(ys[i - 1].dropMax + t * (ys[i].dropMax - ys[i - 1].dropMax)) };
      }
    }
    return null;
  }
  /* 滑杆旁那句话：先说「掉几名」，再说这个数是怎么来的、以及它有多窄。
     数字全由 DSENS 生成，不手写——换个实测结果，这句话跟着变。 */
  function dialNoteText(v) {
    const f = x => Number(x).toFixed(2);
    const cand = DSENS ? DSENS.candAll : 0, hit = DSENS ? DSENS.candWithHit : 0;
    const e = dialEff(v);
    if (!e) return "方言项不参与打分：撞音不扣分。";
    if (Number(v) < 1e-9) return `<b>0＝关：</b>撞忌讳音不扣分。要开就往右拖。`;
    const pts = (50 * Number(v)).toFixed(1);   // 0.5 × 权重 × 100（百分制），不是 0—1 尺度
    /* P97：只判「完全同音」之后，实测样本里一个撞音名都没有（32 盘 753 候选，0 个）。
       这时候还写「平均掉 0.0 名」等于拿一个刻度骗人——所以换一整句话，说清「没人可掉」，
       但仍然保留「撞一次扣几分」这个真实存在的罚则，因为换个命盘就可能踩到书/舒/玖。 */
    if (!hit) {
      return `<b>这一批实测里没有撞音名。</b>32 盘 ${cand} 个候选，没有一个与忌讳音节<b>完全同音</b>，` +
        `所以「掉几名」只能是 0——拖它只会按比例微调其它项的权重，不会让某个名字因此下沉。` +
        `撞一次仍然扣 <b>${pts} 分</b>（百分制），只是这一批里没人踩到；换个命盘就可能踩到书／舒／玖这类字。`;
    }
    const tail = `实测 ${cand} 个候选里只有 ${hit} 个撞音，所以你多半感觉不到它。`;
    return `撞忌讳音的名字平均掉 <b>${e.dropAvg.toFixed(1)} 名</b>（最深 ${e.dropMax} 名）；` +
      `权重 ${f(v)} ＝撞一次扣 <b>${pts} 分</b>（百分制）。${tail}`;
  }

  // 省级姓氏集中度（只影响同名估算，不影响打分）：省榜姓按省/国占比放大，其余姓按剩余份额统一缩放
  const PROV = (typeof DATA !== "undefined" && DATA.prov) || {};
  const PROV_OTHER = (typeof DATA !== "undefined" && DATA.provOther) || {};
  // 同音族（P17）：音节 → [[字, 用字占比], …]；只用来算「听起来像」的量，不改任何打分
  const HOMO = (typeof DATA !== "undefined" && DATA.homo) || {};
  const SYL = (typeof DATA !== "undefined" && DATA.syl) || {};


  /* ---- P33 分年代双口径：官方绝对值锚表 ---- */
  const ANC_NB = (typeof DATA !== "undefined" && DATA.anchorNb) || {};
  const ANC_AA = (typeof DATA !== "undefined" && DATA.anchorAa) || {};
  const ANC_AAC = (typeof DATA !== "undefined" && DATA.anchorAaChar) || {};
  const ANC_AAN = (typeof DATA !== "undefined" && DATA.anchorAaName) || {};

  /* 返回 {kind, perYear?, total?, rank?, chars?, note}
     nb      = 2021 新生儿榜实测（人/年，同龄同名）
     aa      = 全龄榜实测（全国同名总人数）
     aa_rank = 进了全国姓名前 10（只有名次，没有人数）
     aa_char = 整名都是全龄字榜里的老一代常用字（没有名字级人数） */
  function anchorOf(surname, g1, g2, prov) {
    const given = (g1 || "") + (g2 || "");
    if (!given) return null;
    const ss = (SUR_SHARE[surname] != null ? SUR_SHARE[surname] : 0.0003) * provMult(surname, prov);
    if (ANC_NB[given] != null) return { kind: "nb", perYear: ANC_NB[given] * ss, note: "2021 年新生儿榜实测" };
    if (ANC_AA[given] != null) return { kind: "aa", total: ANC_AA[given] * ss, note: "全龄榜实测（各年龄段合计）" };
    const full = surname + given;
    if (ANC_AAN[full] != null) return { kind: "aa_rank", rank: ANC_AAN[full], note: "全国姓名前 10" };
    const cs = given.split("");
    if (cs.every(c => ANC_AAC[c])) {
      return { kind: "aa_char", chars: cs.map(c => [c, ANC_AAC[c]]), note: "老一代常用字" };
    }
    return null;
  }

  /* ---- P34 同音也分年代：全龄 50 字的同音节成员（只提示，不改数值） ---- */
  const AA_HOMO = (typeof DATA !== "undefined" && DATA.aaHomo) || {};
  const AA_SYL = {};
  for (const syl in AA_HOMO) for (const row of AA_HOMO[syl]) AA_SYL[row[0]] = syl;

  function soundAgeOf(given) {
    const per = [];
    let floor = 0, hit = false;
    for (const c of String(given || "")) {
      const syl = SYL[c] || AA_SYL[c];
      const lst = (syl && AA_HOMO[syl]) || [];
      const me = lst.find(x => x[0] === c);
      const others = lst.filter(x => x[0] !== c).map(x => ({ ch: x[0], rank: x[1], n: x[2] }));
      let n = (me && me[2]) ? me[2] : 0;
      others.forEach(o => { if (o.n && o.n > n) n = o.n; });
      if (n > floor) floor = n;
      if (me) hit = true;
      per.push({ ch: c, syl: syl || "", rank: me ? me[1] : null, others: others, n: n });
    }
    return { per: per, floor: floor, hit: hit };
  }

  /* P37：池外字的用字占比，前后端必须同一套——池内取 MAP.sh，池外先查官方字榜，再退「无证据字上界」。
     旧版池外一律 0.0003，而 Python 侧「一」是 0.0068（官方字榜第 6 位），同音/年两边差 20 倍以上。 */
  const HOTR = (typeof DATA !== "undefined" && DATA.hotRank) || {};
  function uOf(ch) {
    if (MAP[ch] && MAP[ch].sh != null) return MAP[ch].sh;
    if (HOTR[ch]) return 0.02 * Math.pow(HOTR[ch], -0.6);
    return T3_CAP;
  }
  function famOf(ch) {
    const syl = SYL[ch];
    if (syl && HOMO[syl]) {
      const fam = HOMO[syl].slice();
      if (!fam.some(x => x[0] === ch)) fam.unshift([ch, uOf(ch)]);   // 池外常用字（如「一」）也要算它自己
      return fam;
    }
    return [[ch, uOf(ch)]];
  }
  const HOT_MIN = 0.02 * Math.pow(50, -0.6);   // 榜单第 50 名的用字占比 ≈0.0019
  function pairBoost(u1, u2) {
    if (Math.min(u1, u2) < HOT_MIN) return 1;
    return Math.min(1 + DUP_BOOST_K * Math.min(u1, u2), DUP_BOOST_CAP);
  }

  function soundRisk(surname, g1, g2, prov) {
    const ss = (SUR_SHARE[surname] != null ? SUR_SHARE[surname] : 0.0003) * provMult(surname, prov);
    const f1 = famOf(g1), f2 = g2 ? famOf(g2) : famOf(g1);
    let p = 0;
    if (!g2) {
      // P86：单字名的同音口径也跟着换成 q·ΣU（旧式 0.5·U² 已废，见 name_prob 的说明）
      for (const a of f1) p += Q_SINGLE * a[1];
    } else {
      for (const a of f1) for (const b of f2) {
        p += a[1] * b[1] * pairBoost(a[1], b[1]);
      }
    }
    return BIRTHS * ss * p;
  }

  /* ---- P35 同名区间：两把尺各开各的区间，永不跨尺拼接 ---- */
  const IV_Y_LO = 0.4, IV_Y_HI = 2.5;        // 模型段 ±2—3 倍
  const IV_NB = [0.75, 1.35];                // 实测段只剩「姓与名独立」这一处误差
  const IV_AA = [1.0, 1.35];                 // 全龄实测只向上开：官方人数准，低的是按姓分摊
  const IV_RANK = [200000, 300000];          // 全国姓名前 10 的官方档位
  function ivOf(surname, g1, g2, prov) {
    const anc = anchorOf(surname, g1, g2, prov);
    const nb = anc && anc.kind === "nb";
    const per = nb ? anc.perYear : dupRisk(surname, g1, g2, prov);
    const band = nb ? IV_NB : [IV_Y_LO, IV_Y_HI];
    let all = null, abasis = null;
    if (anc && anc.kind === "aa" && anc.total) { all = [anc.total * IV_AA[0], anc.total * IV_AA[1]]; abasis = "实测×姓分摊"; }
    else if (anc && anc.kind === "aa_rank") { all = [IV_RANK[0], IV_RANK[1]]; abasis = "官方档位"; }
    return { kind: anc ? anc.kind : null, year: [per * band[0], per * band[1]], year_band: band, year_basis: nb ? "实测×姓分摊" : "模型带", all: all, all_basis: abasis, mixed: false };
  }

  /* ---- P37 同音也开区间：上界＝池外同音字全按「无证据字上界 0.08%」补入 ---- */
  const SYL_ALL = (typeof DATA !== "undefined" && DATA.sylAll) || {};
  const T3_CAP = (typeof DATA !== "undefined" && DATA.t3cap) || 0.0008;
  function missMass(syl) {
    if (!syl) return 0;
    const pool = (HOMO[syl] || []).length;
    const all = SYL_ALL[syl] || pool;
    return Math.max(0, all - pool) * T3_CAP;
  }
  function soundRiskIv(surname, g1, g2, prov) {
    const ss = (SUR_SHARE[surname] != null ? SUR_SHARE[surname] : 0.0003) * provMult(surname, prov);
    const f1 = famOf(g1), f2 = g2 ? famOf(g2) : famOf(g1);
    const lo = soundRisk(surname, g1, g2, prov);
    const S1 = f1.reduce((a, x) => a + x[1], 0);
    const S2 = f2.reduce((a, x) => a + x[1], 0);
    const M1 = missMass(SYL[g1]), M2 = g2 ? missMass(SYL[g2]) : M1;
    let pHi;
    if (!g2) pHi = (lo / (BIRTHS * ss || 1)) + Q_SINGLE * M1;   // P86：q·(S+M)
    else pHi = (lo / (BIRTHS * ss || 1)) + S1 * M2 + S2 * M1 + M1 * M2;
    const hi = BIRTHS * ss * pHi;
    return { lo: lo, hi: hi, ratio: lo > 0 ? hi / lo : 1,
             per: [g1, g2].filter(Boolean).map(c => ({ ch: c, syl: SYL[c] || "",
               pool: (HOMO[SYL[c]] || [1]).length, all: SYL_ALL[SYL[c]] || (HOMO[SYL[c]] || [1]).length,
               miss: missMass(SYL[c]) })) };
  }

  /* ---- P86 单字名同名区间：q（假设）× U（有证据的部分）× 缺字上界 ---- */
  function singleIv(surname, ch, prov) {
    const ss = (SUR_SHARE[surname] != null ? SUR_SHARE[surname] : 0.0003) * provMult(surname, prov);
    const u = uOf(ch), syl = SYL[ch] || "", miss = missMass(syl);
    const per = BIRTHS * ss * Q_SINGLE * u;
    const perHi = BIRTHS * ss * Q_SINGLE * (u + miss);
    const anc = anchorOf(surname, ch, "", prov);
    const all = (anc && anc.kind === "aa" && anc.total) ? [anc.total * IV_AA[0], anc.total * IV_AA[1]] : null;
    return {
      kind: "single", q: Q_SINGLE, q_band: Q_BAND, u: u, syl: syl, miss: miss,
      per: per, per_hi: perHi,
      year: [per * IV_Y_LO, perHi * IV_Y_HI],          // 含「池外同音字」上界
      year_core: [per * IV_Y_LO, per * IV_Y_HI],       // 只算表里有证据的同音字
      all: all, all_basis: all ? "全龄实测×姓分摊" : null,
      anc: anc ? anc.kind : null,
    };
  }

  function provMult(surname, prov) {
    if (!prov || !PROV[prov]) return 1;
    const s = PROV[prov][surname];
    if (s != null) return s / ((SUR_SHARE[surname] != null) ? SUR_SHARE[surname] : 0.0003);
    return PROV_OTHER[prov] || 1;
  }

  function dupRisk(surname, g1, g2, prov) {
    const ss = (SUR_SHARE[surname] != null ? SUR_SHARE[surname] : 0.0003) * provMult(surname, prov);
    const u1 = uOf(g1);
    const u2 = uOf(g2);
    const b = Math.min(1 + DUP_BOOST_K * Math.min(u1, u2), DUP_BOOST_CAP);
    // P86：单字名不乘 boost——boost 标定的是「父母把两个字凑一起」的偏好，单字名没有配对这件事。
    const p = g2 ? u1 * u2 * b : Q_SINGLE * u1;
    return BIRTHS * ss * p;
  }
  /* P21 爆款软惩罚：E=5/年 起扣，E=200/年 扣满，扣到 weight 为止（默认 0.03，0＝关） */
  function dupPen(e, w) {
    if (!w || !(e > 5)) return 0;
    const x = Math.log10(Math.min(e, 1e6) / 5) / Math.log10(200 / 5);
    return Math.round(w * Math.max(0, Math.min(1, x)) * 10000) / 10000;
  }
  /* P36 区间版爆款降权：把 [y0,y1] 整个压进曲线取平均。N 必须与 Python PEN_N 相同、同序取点 */
  const PEN_N = 64;
  function dupPenIv(y0, y1, w) {
    if (!w) return 0;
    const a = y0 > 0 ? y0 : 1e-6;
    if (!(y1 > a)) return dupPen(a, w);
    if (y1 <= 5) return 0;
    if (a >= 200) return Math.round(w * 10000) / 10000;
    const la = Math.log10(a), lb = Math.log10(y1), den = Math.log10(200 / 5);
    let acc = 0;
    for (let i = 0; i < PEN_N; i++) {
      const e = Math.pow(10, la + (lb - la) * (i + 0.5) / PEN_N);
      const x = (Math.log10(Math.min(e, 1e6)) - Math.log10(5)) / den;
      acc += Math.max(0, Math.min(1, x));
    }
    return Math.round(w * acc / PEN_N * 10000) / 10000;
  }

  function dupLevel(v) {
    return v < 0.5 ? "极少" : v < 3 ? "少见" : v < 15 ? "正常" : v < 50 ? "偏多" : v < 200 ? "多" : "爆款";
  }
  function fmtDup(v) { return v < 0.1 ? "<0.1" : v < 10 ? v.toFixed(1) : String(Math.round(v)); }

  /* ---------- 单名打分（P44）：从 generate() 的热循环里抽出来，便于与引擎逐个字段对账 ---------- */
  function mkCtx(surname, prof, opt) {
    opt = opt || {};
    const ctx = {
      opt: opt, mode: opt.mode || "kx", wmap: normWeights(prof), favored: prof.favored || [],
      wd: Math.max(0, Math.min(W_MAX_DIALECT, opt.dialect === undefined ? W_DEFAULT_DIALECT : opt.dialect)),
      dupMode: opt.dupMode === "sound" ? "sound" : "char", useDual: opt.dual !== false,
    };
    ctx.Wt = weightsOf(ctx.wd);
    ctx.need = ctx.favored.reduce((a, w) => a + Math.max(0.01, ctx.wmap[w] || 0), 0) || 1;
    const sBase = surnameBase(surname);
    ctx.gate = GATE;                                   // P46：门槛值随 ctx 走，scoreOne 用它判「整名走忌」
    ctx.glen = (opt.len | 0) === 1 ? 1 : 2;            // P85：名字几个字
    // 音韵数组的「位」：姓占 1 位（复姓在 SUR 里就是一个整体音），名每个字一位。
    // 两字名＝3 位（与旧版 sBase?3:2 的后半一致）；单字名＝2 位。
    ctx.nSyl = (sBase ? 1 : 0) + ctx.glen;
    ctx.ET = [0, 0, 0]; ctx.EI = ["", "", ""]; ctx.EF = ["", "", ""];
    if (sBase) {
      const sp = SUR[surname];
      ctx.ET[0] = sp ? sp.tone : toneOf(sBase);
      ctx.EI[0] = sp ? sp.ini : splitBase(sBase).ini;
      ctx.EF[0] = sp ? sp.fin : splitBase(sBase).fin;
    }
    return ctx;
  }
  // P45：五行权重统一到引擎那把尺（喜用 1.0/0.8/0.7、中立 0.30、慎用 −0.4、无定向 0），
  // 不再用「(权重−0.3)/0.7」居中版——居中版没有负数，走忌的字永远扣不到分。
  const UNDIRECT_W = 0.15;       // 引擎 _char_weight：无定向字给 0.15（不是 0，也不是喜用）
  const rawWOf = (c, wmap) => (c.w === "无定向" ? UNDIRECT_W
    : Math.max(-0.4, Math.min(1, 0.3 + 0.7 * (wmap[c.w] || 0))));
  const ELEMENT_GATE = 0.5;      // 引擎硬门槛：整名平均权重 < 0.5（大致「两字都得是喜用」）不推荐
  let GATE = ELEMENT_GATE;       // P45：可临时放宽（池子凑不够时），放宽后每个候选都带 relaxed 标记

  function scoreOne(surname, a, b, ctx) {
    const rawA = rawWOf(a, ctx.wmap), rawB = rawWOf(b, ctx.wmap);
    const elementRaw = (rawA + rawB) / 2;                 // −1…1
    const element = Math.max(0, Math.min(1, (elementRaw + 1) / 2));
    const belowGate = elementRaw < ELEMENT_GATE;      // P49：这一名本身是否低于标准门槛（放宽后照样标，别把降级藏起来）
    const gated = belowGate;
    const sh = shapeOf(surname, a, b, ctx.mode, ctx.favored);
    const o2 = ctx.nSyl - 2;
    ctx.ET[o2] = a._tone; ctx.EI[o2] = a._ini; ctx.EF[o2] = a._fin;
    ctx.ET[o2 + 1] = b._tone; ctx.EI[o2 + 1] = b._ini; ctx.EF[o2 + 1] = b._fin;
    const eu = euphN(ctx.ET, ctx.EI, ctx.EF, ctx.nSyl, true);
    let ph = eu.score;
    const wa2 = (a.v || "").split("·")[0], wb2 = (b.v || "").split("·")[0];
    if (wa2 && wa2 === wb2) ph -= 0.05;
    ph = Math.max(0, Math.min(1, ph));
    // 喜用覆盖：P45 起与引擎同一套离散认定（主喜用命中 0.6，其余喜用再命中 0.4）
    const isFav = w => w && w !== "无定向" && (ctx.wmap[w] || 0) > 0;
    const prim = ctx.favored && ctx.favored[0];
    let coverage = 0;
    if (prim && (a.w === prim || b.w === prim)) coverage += 0.6;
    if ((ctx.favored || []).some(w => w !== prim && isFav(w) && (a.w === w || b.w === w))) coverage += 0.4;
    coverage = Math.min(1, coverage);
    // 字质：0.6×证据置信档 + 名感分层（T1 .40／T2 .20／其它 .05），与引擎同式
    const quality = ((0.6 * a._q + (a.tf || 0.05)) + (0.6 * b._q + (b.tf || 0.05))) / 2;
    const neutralShare = ((a.w === "无定向" ? 1 : 0) + (b.w === "无定向" ? 1 : 0)) / 2;
    const taste = (a._tn + b._tn) / 2, comfort = (a._con + b._con) / 2;
    const dualR2 = ctx.useDual && a._dual >= 0 && b._dual >= 0
      ? Math.round((a._dual + b._dual) / 2 * 100) / 100 : 0;   // 与引擎同一步四舍五入
    const shapeFin = Math.min(1, sh.score + 0.10 * dualR2);
    const dial2 = Math.max(0, 1 - a._dpen - b._dpen - (a._cs && a._cs === b._cs ? 0.3 : 0));
    const anc = anchorOf(surname, a.c, b.c, ctx.opt.prov);
    const dupModel = dupRisk(surname, a.c, b.c, ctx.opt.prov);
    // 官方实测优先：新生儿榜命中就用实测人数，没有实测才退回模型
    const dupChar = (anc && anc.kind === "nb") ? anc.perYear : dupModel;
    const dupE = ctx.dupMode === "sound" ? soundRisk(surname, a.c, b.c, ctx.opt.prov) : dupChar;
    // P36：char 口径按区间平均扣（同音族的误差结构不同，仍按点值，不硬套）
    const ivNow = ivOf(surname, a.c, b.c, ctx.opt.prov);
    const sivNow = soundRiskIv(surname, a.c, b.c, ctx.opt.prov);          // P37
    const dPen = ctx.dupMode === "sound" ? dupPenIv(sivNow.lo, sivNow.hi, ctx.opt.dupW || 0)
                                     : dupPenIv(ivNow.year[0], ivNow.year[1], ctx.opt.dupW || 0);
    const col = (ctx.opt.nat === 0) ? { score: 1, hits: [] } : colloc(a, b);
    let total = ctx.Wt.element * element + ctx.Wt.coverage * coverage + ctx.Wt.phonetic * ph +
      ctx.Wt.quality * quality + ctx.Wt.shape * shapeFin + ctx.Wt.rarity * comfort + ctx.Wt.taste * taste +
      ctx.Wt.dialect * dial2 + (ctx.Wt.colloc || 0) * col.score;
    total += ctx.Wt.neutral * neutralShare;      // 引擎的「中立惩罚」−0.10×无定向占比，网页此前漏了
    total -= dPen;                              // 爆款降权只在前端（引擎在生成侧做），对账时要加回来
    return {
      name: surname + a.c + b.c, given: a.c + b.c,
      total: Math.round(total * 1000) / 1000,
      totalCore: Math.round((total + dPen) * 1000) / 1000,   // 不含爆款降权的「口径分」，用于与引擎对账
      gated: gated,
      belowGate: belowGate,
      elementRaw: r2(elementRaw),
      mismatch: gated ? "整名走忌（平均权重 " + r2(elementRaw) + " < " + ELEMENT_GATE + "），不推荐" : "",
      clash: (ctx.opt.zuo === 0 ? { level: "", items: [] } : clash(surname, a, b)),
      parts: { element: r2(element), elementRaw: r2(elementRaw), coverage: r2(coverage), phonetic: r2(ph), quality: r2(quality), shape: r2(shapeFin), taste: r2(taste), rarity: r2(comfort), dialect: r2(dial2), dual: r2(dualR2), dupPen: dPen, neutral: r2(neutralShare), colloc: r2(col.score), collocHits: col.hits },
      wuge: sh.w, sancai: sh.sancai, renWx: sh.renWx, tones: [a._tone, b._tone], tiers: a.l + b.l,
      cant: [a._cs, b._cs], cantHit: [a._dhit, b._dhit].filter(Boolean).map(h => h.kind + h.word),
      dualHit: [a, b].map(c => c._dual === 1 ? "同" : (c._dual === 0 ? "异" : "—")),
      dup: dupE,
      dupChar: dupChar,
      dupModel: dupModel,
      sage: soundAgeOf(a.c + b.c),
      iv: ivNow,
      anc: anc,
      dupSound: soundRisk(surname, a.c, b.c, ctx.opt.prov),
      sIv: sivNow,
      dupMult: provMult(surname, ctx.opt.prov),
      euph: { score: r2(ph), pattern: eu.pattern, notes: eu.items.map(
        ([t, d]) => `${d > 0 ? "+" : ""}${d.toFixed(2)} ${t}`) },
    };
    
  }

  /* ---------- 单字名打分（P85）：姓名只有「姓＋1 字」 ----------
     与两字名同一把权重尺，但有两处必须不一样，不能照抄：
     ① 搭配（两字连读）这一路对单字名没有意义——把它的权重按比例退给其它路，
        而不是给满分（给满分等于凭空送 5 分）；
     ② 同名人数不给数：官方榜只给两字名，单字名的分布我们没有校准数据，
        硬套两字模型就是编数，所以这一项标「未查」，卡片与报告都写清楚。 */
  function scoreOne1(surname, a, ctx) {
    const elementRaw = rawWOf(a, ctx.wmap);
    const element = Math.max(0, Math.min(1, (elementRaw + 1) / 2));
    const belowGate = elementRaw < ELEMENT_GATE;
    const sh = shapeOf(surname, a, null, ctx.mode, ctx.favored);
    const o = ctx.nSyl - 1;
    ctx.ET[o] = a._tone; ctx.EI[o] = a._ini; ctx.EF[o] = a._fin;
    const eu = euphN(ctx.ET, ctx.EI, ctx.EF, ctx.nSyl, true);
    const ph = Math.max(0, Math.min(1, eu.score));
    const isFav = w => w && w !== "无定向" && (ctx.wmap[w] || 0) > 0;
    const prim = ctx.favored && ctx.favored[0];
    let coverage = 0;
    if (prim && a.w === prim) coverage += 0.6;
    if ((ctx.favored || []).some(w => w !== prim && isFav(w) && a.w === w)) coverage += 0.4;
    coverage = Math.min(1, coverage);
    const quality = 0.6 * a._q + (a.tf || 0.05);
    const neutralShare = a.w === "无定向" ? 1 : 0;
    const taste = a._tn, comfort = a._con;
    const dualR = (ctx.useDual && a._dual >= 0) ? a._dual : 0;
    const shapeFin = Math.min(1, sh.score + 0.10 * dualR);
    const dial = Math.max(0, 1 - a._dpen);
    const W = ctx.Wt;
    const dIv = singleIv(surname, a.c, ctx.opt.prov);
    // P86：单字名也有同名了，就按同一条曲线扣（口径与两字名一致：用「不含缺字上界」的 core 区间）
    const dPen = dupPenIv(dIv.year_core[0], dIv.year_core[1], ctx.opt.dupW || 0);
    const usable = 1 - (W.colloc || 0);                    // 去掉不适用的一路，其余按比例放大
    const fix = v => (usable > 0 ? v / usable : v);
    const rawTotal = W.element * element + W.coverage * coverage + W.phonetic * ph +
      W.quality * quality + W.shape * shapeFin + W.rarity * comfort + W.taste * taste +
      W.dialect * dial;
    const total = fix(rawTotal + W.neutral * neutralShare) - dPen;
    return {
      name: surname + a.c, given: a.c,
      total: Math.round(total * 1000) / 1000,
      totalCore: Math.round((total + dPen) * 1000) / 1000,   // 不含降权的口径分
      gated: belowGate, belowGate: belowGate,
      elementRaw: r2(elementRaw),
      mismatch: belowGate ? "整名走忌（权重 " + r2(elementRaw) + " < " + ELEMENT_GATE + "），不推荐" : "",
      clash: { level: "", items: [], why: "单字名只有姓与名一次相接，连读判断放在顺口那一路里" },
      parts: { element: r2(element), elementRaw: r2(elementRaw), coverage: r2(coverage), phonetic: r2(ph),
        quality: r2(quality), shape: r2(shapeFin), taste: r2(taste), rarity: r2(comfort), dialect: r2(dial),
        dual: r2(dualR), dupPen: dPen, neutral: r2(neutralShare), colloc: null,
        collocHits: [], collocWhy: "单字名没有两字连读，这一路不适用（权重已按比例退给其它路）" },
      wuge: sh.w, sancai: sh.sancai, renWx: sh.renWx, tones: [a._tone], tiers: a.l, glen: 1,
      cant: [a._cs], cantHit: (a._dhit ? [a._dhit.kind + a._dhit.word] : []),
      dualHit: [a._dual === 1 ? "同" : (a._dual === 0 ? "异" : "—")],
      dup: dIv.per, dupChar: dIv.per, dupModel: dIv.per, dupSound: null,
      sIv: null, iv: dIv, anc: null, sage: null,
      dupWhy: "单字名按「q·U」估：q＝单字名占全部名字的比例（默认 0.06；上界 0.11 由官方榜反推、下界 0.03 无出处，可在表单里调），U＝该字用字占比；" +
        "区间下界只算表里有证据的同音字，上界把池外同音字按 0.08% 全补进来。",
      dupMult: provMult(surname, ctx.opt.prov),
      euph: { score: r2(ph), pattern: eu.pattern, notes: eu.items.map(([t, d]) => (d > 0 ? "+" : "") + d.toFixed(2) + " " + t) },
    };
  }

  /* ---------- 单字名生成（P85）：姓 + 1 字 ---------- */
  function generateSingle(surname, prof, opt) {
    opt = opt || {};
    const gateMode = opt.gate === "strict" ? "strict" : (opt.gate === "off" ? "off" : "auto");
    GATE = (opt.__relaxed || gateMode === "off") ? -1 : ELEMENT_GATE;
    const mode = opt.mode || "kx", sex = opt.sex || "", tier = opt.tier || "s";
    const wmap = normWeights(prof);
    const wd = Math.max(0, Math.min(W_MAX_DIALECT, opt.dialect === undefined ? W_DEFAULT_DIALECT : opt.dialect));
    const fem = new Set(DATA.fem), masc = new Set(DATA.masc);
    let pool = DATA.chars.filter(c => {
      if (tier === "s" && c.l !== "S") return false;
      if (tier === "sa" && c.l === "B") return false;
      return true;
    });
    pool = pool.filter(c => {
      if (sex === "male" && fem.has(c.c)) return false;
      if (sex === "female" && masc.has(c.c)) return false;
      return true;
    });
    if (opt.avoid) pool = pool.filter(c => !opt.avoid.includes(c.c));
    const warm = pool.filter(c => idealWarm(wmap, c));
    const P = warm.length >= 12 ? warm : pool;
    const sBase = surnameBase(surname);
    const ctx = mkCtx(surname, prof, Object.assign({}, opt, { len: 1 }));
    const out = [];
    let blocked = 0, gateBlocked = 0;
    for (const c of P) {
      const bad = homophone(sBase + c._b);
      if (bad) { blocked++; continue; }
      if (rawWOf(c, wmap) < GATE) { gateBlocked++; continue; }
      out.push(scoreOne1(surname, c, ctx));
    }
    out.sort((x, y) => y.total - x.total || x.given.localeCompare(y.given));
    const picked = [], seen = {}, seenRad = {}, seenSem = {};
    const radQ = opt.radQ == null ? 4 : opt.radQ, semQ = opt.semQ == null ? 3 : opt.semQ;
    let quotaBlocked = 0;
    for (const s of out) {
      const ch = s.given, m = MAP[ch];
      const rk = (m && m.r) || ("_" + ch), yk = (m && m.y) || ("_" + ch);
      if ((seen[ch] || 0) + 1 > 2) { quotaBlocked++; continue; }                // 同一个字最多用两次
      if (radQ && (seenRad[rk] || 0) + 1 > radQ) { quotaBlocked++; continue; }
      if (semQ && (seenSem[yk] || 0) + 1 > semQ) { quotaBlocked++; continue; }
      seen[ch] = (seen[ch] || 0) + 1;
      if (radQ) seenRad[rk] = (seenRad[rk] || 0) + 1;
      if (semQ) seenSem[yk] = (seenSem[yk] || 0) + 1;
      picked.push(s);
      if (picked.length >= (opt.top || 10)) break;
    }
    const want = opt.top || 10;
    if (gateMode === "auto" && GATE > 0 && picked.length < want && !opt.__relaxed) {
      const keep = GATE;
      let alt = null;
      try { alt = generateSingle(surname, prof, Object.assign({}, opt, { __relaxed: true })); }
      finally { GATE = keep; }
      if (alt.length > picked.length) {
        alt.relaxedGate = keep; alt.relaxGain = alt.length - picked.length;
        alt.gate = keep; alt.gateMode = gateMode;
        alt.quota = { radQ: radQ, semQ: semQ }; alt.len = 1;
        return alt;
      }
    }
    picked.len = 1;
    picked.topAsked = want;
    picked.capped = picked.length < want;
    picked.blockedCount = blocked;
    picked.blockedSample = [];
    picked.gate = GATE;
    picked.gateMode = gateMode;
    picked.gateRelaxed = (gateMode === "auto" && GATE < ELEMENT_GATE);
    picked.relaxedIn = picked.filter(x => x.belowGate).length;
    picked.quota = { radQ: radQ, semQ: semQ };
    picked.poolSize = P.length;
    picked.scanned = P.length;
    picked.stat = { all: DATA.chars.length, tier: DATA.chars.filter(c => tier === "s" ? c.l === "S" : true).length,
      sex: pool.length, avoid: pool.length, warm: warm.length, used: P.length, warmUsed: warm.length >= 12,
      scanned: P.length, homoBlocked: blocked, gateBlocked: gateBlocked, cands: out.length, quotaBlocked: quotaBlocked,
      outCount: out.length, picked: picked.length, want: want, gate: GATE, gateMode: gateMode };
    return picked;
  }

  function generate(surname, prof, opt) {
    opt = opt || {};
    if ((opt.len | 0) === 1) return generateSingle(surname, prof, opt);   // P85：单字名走另一条
    // P46：门槛三态交给用户——严格剔除／自动放宽（默认）／完全不筛
    const gateMode = opt.gate === "strict" ? "strict" : (opt.gate === "off" ? "off" : "auto");
    GATE = (opt.__relaxed || gateMode === "off") ? -1 : ELEMENT_GATE;   // P49：__relaxed 进来的那一遍才真的不筛
    const mode = opt.mode || "kx";
    const sex = opt.sex || "";
    const tier = opt.tier || "s";
    const wmap = normWeights(prof);
    const favored = prof.favored || [];
    const wd = Math.max(0, Math.min(W_MAX_DIALECT, opt.dialect === undefined ? W_DEFAULT_DIALECT : opt.dialect));
    const dupMode = opt.dupMode === "sound" ? "sound" : "char";
    const Wt = weightsOf(wd);
    const useDual = opt.dual !== false;
    const need = favored.reduce((a, w) => a + Math.max(0.01, wmap[w] || 0), 0) || 1;
    const fem = new Set(DATA.fem), masc = new Set(DATA.masc);

    // P48：池子漏斗逐级计数（报告与页面共用，数字全部来自这里，不另算）
    const funnel = { all: DATA.chars.length, tier: 0, sex: 0, avoid: 0, warm: 0, used: 0, warmUsed: false };
    let pool = DATA.chars.filter(c => {
      if (tier === "s" && c.l !== "S") return false;
      if (tier === "sa" && c.l === "B") return false;
      return true;
    });
    funnel.tier = pool.length;
    pool = pool.filter(c => {
      if (sex === "male" && fem.has(c.c)) return false;
      if (sex === "female" && masc.has(c.c)) return false;
      return true;
    });
    funnel.sex = pool.length;
    if (opt.avoid) pool = pool.filter(c => !opt.avoid.includes(c.c));
    funnel.avoid = pool.length;
    const warm = pool.filter(c => idealWarm(wmap, c));
    funnel.warm = warm.length;
    const P = warm.length >= 12 ? warm : pool;
    funnel.used = P.length;
    funnel.warmUsed = warm.length >= 12;

    const sBase = surnameBase(surname);
    const sIni = SUR[surname] ? SUR[surname].ini : splitBase(sBase).ini;
    const sFin = SUR[surname] ? SUR[surname].fin : splitBase(sBase).fin;
    const sTone = SUR[surname] ? SUR[surname].tone : toneOf(sBase);
    const hasSur = !!sBase;
    // P44 抽出 mkCtx/scoreOne 后，热循环仍就地近似打分，这套临时数组必须留在这里
    const nSyl = sBase ? 3 : 2;
    const ET = [0, 0, 0], EI = ["", "", ""], EF = ["", "", ""];
    if (sBase) {
      const sp = SUR[surname];
      const sb = sp ? null : splitBase(sBase);
      ET[0] = sp ? sp.tone : toneOf(sBase);
      EI[0] = sp ? sp.ini : sb.ini;
      EF[0] = sp ? sp.fin : sb.fin;
    }
    const N = P.length;
    const buckets = new Array(1001);
    let blockedCount = 0, gateBlocked = 0, quotaBlocked = 0;
    const blockedSample = [];

    const vOf = c => (c.w === "无定向" ? UNDIRECT : (wmap[c.w] || 0));

    for (let i = 0; i < N && !opt.gen; i++) {
      const a = P[i];
      const va = vOf(a);
      const ja = a._b;
      for (let j = 0; j < N; j++) {
        if (i === j) continue;
        const b = P[j];
        // 谐音：先拦，最便宜
        const joined = sBase + ja + b._b;
        const bad = homophone(joined);
        if (bad) {
          blockedCount++;
          if (blockedSample.length < 5) blockedSample.push({ name: surname + a.c + b.c, word: bad });
          continue;
        }
        const vb = vOf(b);
        const rawA = a.w === "无定向" ? UNDIRECT_W : Math.max(-0.4, Math.min(1, 0.3 + 0.7 * va));
        const rawB = b.w === "无定向" ? UNDIRECT_W : Math.max(-0.4, Math.min(1, 0.3 + 0.7 * vb));
        const elementRaw = (rawA + rawB) / 2;
        if (elementRaw < GATE) { gateBlocked++; continue; }   // P45：与引擎同一道硬门槛；P48 开始计数
        const element = Math.max(0, Math.min(1, (elementRaw + 1) / 2));

        // 顺口度（P18）
        const o = nSyl - 2;
        ET[o] = a._tone; EI[o] = a._ini; EF[o] = a._fin;
        ET[o + 1] = b._tone; EI[o + 1] = b._ini; EF[o + 1] = b._fin;
        let ph = euphN(ET, EI, EF, nSyl, false).score;
        const wa = (a.v || "").split("·")[0], wb = (b.v || "").split("·")[0];
        if (wa && wa === wb) ph -= 0.05;                 // 同五音堆叠（如两字全唇音）轻微扣分
        ph = Math.max(0, Math.min(1, ph));

        const isFav = w => w && w !== "无定向" && (wmap[w] || 0) > 0;
        const prim = favored[0];
        let coverage = 0;
        if (prim && (a.w === prim || b.w === prim)) coverage += 0.6;
        if (favored.some(w => w !== prim && isFav(w) && (a.w === w || b.w === w))) coverage += 0.4;
        coverage = Math.min(1, coverage);

        const quality = ((0.6 * a._q + (a.tf || 0.05)) + (0.6 * b._q + (b.tf || 0.05))) / 2;
        const neutralShare = ((a.w === "无定向" ? 1 : 0) + (b.w === "无定向" ? 1 : 0)) / 2;
        const taste = (a._tn + b._tn) / 2;
        const comfort = (a._con + b._con) / 2;

        // 字形先粗算（用平均笔画近似，避免每对都建五格对象）；音韵双路作旁证
        const mean = (a[mode === "kx" ? "_kx" : "_cn"] + b[mode === "kx" ? "_kx" : "_cn"]) / 2;
        const bal = Math.max(0, 1 - Math.abs(mean - 11) / 11);
        const dualR = useDual && a._dual >= 0 && b._dual >= 0 ? (a._dual + b._dual) / 2 : 0;
        const shapeApprox = Math.min(1, 0.5 + 0.10 * dualR);   // 粗算：三才基准 0.5，已知项只有双路一致

        const dial = Math.max(0, 1 - a._dpen - b._dpen - (a._cs && a._cs === b._cs ? 0.3 : 0));

        const total = Wt.element * element + Wt.coverage * coverage + Wt.phonetic * ph +
          Wt.quality * quality + Wt.shape * shapeApprox + Wt.rarity * comfort + Wt.taste * taste +
          Wt.dialect * dial + Wt.neutral * neutralShare;
        const bkt = Math.min(1000, Math.max(0, Math.round(total * 1000)));
        (buckets[bkt] || (buckets[bkt] = [])).push(i * N + j);
      }
    }

    // 从高分桶往下取，够 1,200 个就停
    const CAP = 1200, cands = [];
    for (let bkt = 1000; bkt >= 0 && cands.length < CAP; bkt--) {
      const arr = buckets[bkt];
      if (!arr) continue;
      for (let k = 0; k < arr.length && cands.length < CAP; k++) cands.push(arr[k]);
    }

    // P49：原来的触发条件是「进精算的候选 < 2×要几个」，而精算固定截 1,200 组，所以要 600 个以上才可能触发——
    // 实测常规用法永远走不到。真正把名单压短的是多样性配额，所以改成「配额筛完仍不满」才放宽。

    const out = [];
    /* 一对字 → 一个完整候选：热循环只做粗算，精确分走 scoreOne（P44 抽出，便于对账） */
    const ctx = mkCtx(surname, prof, opt);
    const mk = (a, b) => scoreOne(surname, a, b, ctx);

    /* 家族辈分字（P19）：位置固定，只做 1×N；五行门槛只算自由字 */
    const genCh = opt.gen ? (GENX[opt.gen] || CH[opt.gen] || null) : null;
    if (opt.gen && opt.avoid && opt.avoid.includes(opt.gen)) {
      const err = new Error(`辈分字「${opt.gen}」同时写在避讳字里，请先取消避讳`);
      err.code = "GEN_CONFLICT";
      throw err;
    }
    if (opt.gen && !genCh) {
      const err = new Error(`辈分字「${opt.gen}」不在名池（1,223 字）与辈分备用表（23 字）里，请换一个字`);
      err.code = "GEN_CHAR_MISSING";
      throw err;
    }
    if (genCh) {
      const pos = opt.genPos | 0;
      const free = P.filter(c => c.c !== genCh.c);
      for (const c of free) {
        if (vOf(c) < 0.15) continue;                       // 自由字自己必须站得住
        const pairs = pos === 1 ? [[genCh, c]] : pos === 2 ? [[c, genCh]] : [[genCh, c], [c, genCh]];
        for (const [a, b] of pairs) {
          const joined = sBase + a._b + b._b;
          const bad = homophone(joined);
          if (bad) { blockedCount++; if (blockedSample.length < 5) blockedSample.push({ name: surname + a.c + b.c, word: bad }); continue; }
          out.push(mk(a, b));
        }
      }
      out.genChar = { ch: genCh.c, wx: genCh.w, pos, extra: genCh.l === "G" };
    } else {
      for (const code of cands) {
        const i = Math.floor(code / N), j = code % N;
        out.push(mk(P[i], P[j]));
      }
    }
    out.sort((x, y) => y.total - x.total || x.given.localeCompare(y.given));
    /* P21 多样性：同一个字在所有候选里最多出现 2 次（不分首末）；辈分字豁免。
       旧口径「首字/末字各 2 次」会让 沐 出现 4 次：沐涵/沐泽/溪沐/湘沐。 */
    const picked = [], seen = {}, seenRad = {};
    const genC = out.genChar ? out.genChar.ch : "";
    const radQ = opt.radQ == null ? 4 : opt.radQ;      // P22：同部首候选配额（0＝不限）
    const semQ = opt.semQ == null ? 3 : opt.semQ;      // P23：同义类候选配额（0＝不限）
    const seenSem = {};
    for (const s of out) {
      const cnt = {}, rads = {}, sems = {};
      for (const ch of s.given) {
        if (ch === genC) continue;
        cnt[ch] = (cnt[ch] || 0) + 1;
        const m = MAP[ch];
        const key = (m && m.r) || ("_" + ch);          // 部首缺失按单字独立，不并桶
        rads[key] = (rads[key] || 0) + 1;
        const yk = (m && m.y) || ("_" + ch);
        sems[yk] = (sems[yk] || 0) + 1;
      }
      let ok = true;
      for (const ch in cnt) if ((seen[ch] || 0) + cnt[ch] > 2) { ok = false; break; }
      if (ok && radQ) for (const k in rads) if ((seenRad[k] || 0) + rads[k] > radQ) { ok = false; break; }
      if (ok && semQ) for (const k in sems) if ((seenSem[k] || 0) + sems[k] > semQ) { ok = false; break; }
      if (!ok) { quotaBlocked++; continue; }
      for (const ch in cnt) seen[ch] = (seen[ch] || 0) + cnt[ch];
      if (radQ) for (const k in rads) seenRad[k] = (seenRad[k] || 0) + rads[k];
      if (semQ) for (const k in sems) seenSem[k] = (seenSem[k] || 0) + sems[k];
      picked.push(s);
      if (picked.length >= (opt.top || 10)) break;
    }
    // P49：放宽按「配额筛完还差几个」判（这是真闸），并把严格那一遍的数字留全
    const topAsked0 = opt.top || 10;
    if (gateMode === "auto" && GATE > 0 && picked.length < topAsked0 && !opt.__relaxed) {
      const keep = GATE;
      let alt = null;
      try {
        alt = generate(surname, prof, Object.assign({}, opt, { __relaxed: true }));
      } finally { GATE = keep; }
      const gain = alt.length - picked.length;
      // 放宽只有买到名字才算数；买不到就退回严格那一版，并把「真正的闸是配额」说出来（P49）
      if (gain > 0) {
        alt.relaxedGate = keep;
        alt.relaxGain = gain;
        alt.strictStat = { gate: keep, scanned: N * (N - 1), homoBlocked: blockedCount, gateBlocked: gateBlocked,
          cands: cands.length, quotaBlocked: quotaBlocked, strictPicked: picked.length,
          want: topAsked0, pool: P.length };
        return alt;
      }
      picked.relaxFutile = { gate: keep, strictPicked: picked.length, relaxedPicked: alt.length,
        want: topAsked0, quotaBlocked: quotaBlocked, gateBlocked: gateBlocked };
    }

    if (out.genChar) picked.genChar = out.genChar;
    picked.blockedCount = blockedCount;
    picked.topAsked = opt.top || 10;                 // P42：要了几个
    picked.capped = picked.length < picked.topAsked; // P42：被池子/配额截断（不是出错）
    picked.blockedSample = blockedSample;
    picked.gateRelaxed = (gateMode === "auto" && GATE < ELEMENT_GATE);   // 只有「自动放宽」真的放宽时才提示
    picked.gate = GATE;
    picked.gateMode = gateMode;
    picked.relaxedIn = picked.filter(x => x.belowGate).length;   // 其中低于标准门槛的（放宽才进来的）
    picked.quota = { radQ: radQ, semQ: semQ };                   // P51：这次实际用的名额约束（进分享码与报告）
    picked.poolSize = P.length;
    picked.scanned = N * (N - 1);
    picked.stat = Object.assign({}, funnel, {
      scanned: N * (N - 1), homoBlocked: blockedCount, gateBlocked: gateBlocked,
      cands: cands.length, quotaBlocked: quotaBlocked, outCount: out.length,
      picked: picked.length, want: picked.topAsked, gate: GATE, gateMode: gateMode
    });
    return picked;
  }

  /* P50：配额试算——同一命盘／字库／「要几个」，换几档配额看**实测**能出几名。
     只在用户点按钮时跑（6 档 × 约 0.6 秒），不挂主流程；数字全部当场跑出来，不预估。 */
  function quotaProbe(surname, prof, opt) {
    const base = Object.assign({}, opt, { gate: "auto" });
    const r0 = opt.radQ == null ? 4 : opt.radQ, s0 = opt.semQ == null ? 3 : opt.semQ;
    const want = opt.top || 10;
    const combos = [
      { lb: "严格", semQ: 2, radQ: 3 }, { lb: "默认", semQ: 3, radQ: 4 },
      { lb: "宽松", semQ: 4, radQ: 5 }, { lb: "只放部首", semQ: 3, radQ: 6 },
      { lb: "部首再放", semQ: 3, radQ: 8 }, { lb: "不限", semQ: 0, radQ: 0 }
    ];
    const seen = {}, rows = [];
    const cur = generate(surname, prof, base);
    const curSet = new Set(cur.map(x => x.given));
    const radMaxOf = list => {
      const cnt = {};
      for (const x of list) for (const ch of x.given) {
        const m = MAP[ch], k = (m && m.r) || ("_" + ch);
        cnt[k] = (cnt[k] || 0) + 1;
      }
      const v = Object.values(cnt);
      return v.length ? Math.max.apply(null, v) : 0;
    };
    for (const c of combos) {
      const key = c.semQ + "/" + c.radQ;
      if (seen[key]) continue;
      seen[key] = 1;
      const t0 = Date.now();
      const isCur = c.semQ === s0 && c.radQ === r0;
      const list = isCur ? cur : generate(surname, prof, Object.assign({}, base, { radQ: c.radQ, semQ: c.semQ }));
      let same = 0;
      if (!isCur) for (const x of list) if (curSet.has(x.given)) same++;
      rows.push({ lb: c.lb, semQ: c.semQ, radQ: c.radQ, got: list.length, radMax: radMaxOf(list),
        isCur: isCur, overlap: isCur ? list.length : same, ms: Date.now() - t0 });
    }
    return { want: want, rows: rows, current: { semQ: s0, radQ: r0, got: cur.length } };
  }

  global.APP = { generate, generateSingle, scoreOne, scoreOne1, mkCtx, quotaProbe, wuge, sancai: sancaiOf, shapeOf, toneOf, shuli, normWeights, MAP, CH, clash, colloc,
    dupRisk, soundRisk, dupPen, dupLevel, fmtDup, provMult, famOf, euphN, tieIndex, tieNote, tieCompare, tieRows, tieSay, tieCode, tieParse, tieNo, tieSrc, ivOfName, _tieDays, _tieToday, TIE_KEYS, TIE_STALE_DAYS, TIE_BAND, anchorOf, soundAgeOf, ivOf, dupPenIv, soundRiskIv,
    singleIv, Q_BAND, Q_LO, Q_HI, Q_DEFAULT, setSingleQ, getSingleQ, qNoteText,
    dialectHit, tabooReach, tabooDetail, dialEff, dialNoteText, DSENS, W_MAX_DIALECT, SURCANT, surCantNote, dialBlind, blindText,
    knownPit, pitCount,
    get Q_SINGLE() { return Q_SINGLE; } };
})(typeof window !== "undefined" ? window : globalThis);
