/* P109：二维码生成器（byte 模式 / 纠错 L / mask 固定 0）
   为什么自己写：这一页是纯前端，不能联网调接口，也不能引入 40KB 的库——
   565 个字符没人能用眼睛抄，纸上的码只能靠扫码。
   参数表 QR_RS_L 在 qr_tables.js（ISO 18004 标准常量）。
   正确性不靠「看起来像」：work/p109/gold.py 用 python-qrcode 锁死 version 与 mask 生成金标矩阵，
   work/p109/cmp.js 逐模块比对，必须 100% 相同。 */
(function (global) {
  "use strict";
  const EXP = new Array(512), LOG = new Array(256);
  (function () {
    let x = 1;
    for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
  })();
  const mul = (a, b) => (a === 0 || b === 0) ? 0 : EXP[LOG[a] + LOG[b]];

  /* 生成多项式（最高次在末尾），degree = 纠错码字数 */
  function divisor(degree) {
    const r = new Array(degree).fill(0); r[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i++) {
      for (let j = 0; j < degree; j++) {
        r[j] = mul(r[j], root);
        if (j + 1 < degree) r[j] ^= r[j + 1];
      }
      root = mul(root, 2);
    }
    return r;
  }
  /* 余式 = 该块数据的纠错码字 */
  function remainder(data, div) {
    const r = new Array(div.length).fill(0);
    for (let k = 0; k < data.length; k++) {
      const f = data[k] ^ r.shift();
      r.push(0);
      for (let i = 0; i < r.length; i++) r[i] ^= mul(div[i], f);
    }
    return r;
  }

  function utf8(s) {
    const out = [];
    for (const ch of String(s)) {
      let c = ch.codePointAt(0);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  function dataCodewords(v) {
    const b = QR_RS_L[v];
    let n = 0;
    for (let i = 0; i < b.length; i++) n += b[i][1];
    return n;
  }
  function ccBits(v) { return v < 10 ? 8 : 16; }

  function pickVersion(len) {
    for (let v = 1; v <= 40; v++) {
      if (!QR_RS_L[v]) continue;
      if (4 + ccBits(v) + 8 * len <= 8 * dataCodewords(v)) return v;
    }
    return null;
  }

  /* 位流 → 码字 */
  function buildCodewords(bytes, v) {
    const bits = [];
    const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    push(4, 4);                       // byte 模式
    push(bytes.length, ccBits(v));
    for (const b of bytes) push(b, 8);
    const cap = 8 * dataCodewords(v);
    push(0, Math.min(4, cap - bits.length));          // 终止符
    while (bits.length % 8 !== 0) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
      data.push(b);
    }
    const pad = [0xec, 0x11];
    for (let i = 0; data.length < dataCodewords(v); i++) data.push(pad[i % 2]);

    const blocks = QR_RS_L[v];
    const parts = [];
    let off = 0;
    for (const [total, dc] of blocks) {
      const chunk = data.slice(off, off + dc); off += dc;
      parts.push({ data: chunk, ecc: remainder(chunk, divisor(total - dc)) });
    }
    const out = [];
    const maxD = Math.max.apply(null, parts.map(p => p.data.length));
    for (let i = 0; i < maxD; i++) for (const p of parts) if (i < p.data.length) out.push(p.data[i]);
    const maxE = Math.max.apply(null, parts.map(p => p.ecc.length));
    for (let i = 0; i < maxE; i++) for (const p of parts) if (i < p.ecc.length) out.push(p.ecc[i]);
    return out;
  }

  function alignPositions(v) {
    if (v === 1) return [];
    const n = Math.floor(v / 7) + 2;
    const size = v * 4 + 17;
    const step = (v === 32) ? 26 : Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2;
    const res = [6];
    for (let pos = size - 7; res.length < n; pos -= step) res.splice(1, 0, pos);
    return res;
  }

  /* 生成矩阵：返回 {size, v, m:[[0/1]]}，1 = 黑 */
  function encode(text, opt) {
    opt = opt || {};
    /* P110：mask 必须真的打上。格式信息里写死的是 mask 0，代码也必须按 mask 0 打点；
       早期版本只在「调用方显式传 mask:0」时才打，于是 QR.svg()（不传 mask）印出来的码
       格式位说 mask 0、数据却没打 mask —— 自相矛盾，任何解码器都读不出来。
       现在默认就是 0，传别的值直接报错（格式位没实现）。 */
    if (opt.mask != null && opt.mask !== 0) throw new Error("这一版只实现了 mask 0");
    opt = Object.assign({}, opt, { mask: 0 });
    const bytes = utf8(text);
    const v = opt.version || pickVersion(bytes.length);
    if (!v) throw new Error("太长，一页二维码装不下（超过 v40 L）");
    const size = v * 4 + 17;
    const m = [], fn = [];
    for (let y = 0; y < size; y++) { m.push(new Array(size).fill(0)); fn.push(new Array(size).fill(0)); }

    const set = (x, y, val) => { if (x >= 0 && y >= 0 && x < size && y < size) { m[y][x] = val ? 1 : 0; fn[y][x] = 1; } };
    const setRaw = (x, y, val) => { if (x >= 0 && y >= 0 && x < size && y < size && !fn[y][x]) m[y][x] = val ? 1 : 0; };

    // 三个定位图案 + 分隔带
    const finder = (cx, cy) => {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 2 && d !== 4 ? 1 : 0);
      }
    };
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);

    // 定时图案：只画空白处。先画定位图案再画定时，会把定位图案的边覆盖成黑白相间——12 个模块的错
    for (let i = 0; i < size; i++) {
      if (!fn[i][6]) set(6, i, i % 2 === 0 ? 1 : 0);
      if (!fn[6][i]) set(i, 6, i % 2 === 0 ? 1 : 0);
    }

    // 校正图案
    const ap = alignPositions(v);
    for (let i = 0; i < ap.length; i++) for (let j = 0; j < ap.length; j++) {
      const cx = ap[i], cy = ap[j];
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 1 ? 1 : 0);
      }
    }

    // 版本信息（v >= 7）
    if (v >= 7) {
      let rem = v;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ (((rem >>> 11) & 1) * 0x1f25);
      const bits = (v << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const bit = (bits >>> i) & 1;
        const a = size - 11 + i % 3, b = Math.floor(i / 3);
        set(a, b, bit); set(b, a, bit);
      }
    }

    // 格式信息位置先占位（值最后写）
    const fmtCells = [];
    for (let i = 0; i <= 5; i++) fmtCells.push([8, i]);
    fmtCells.push([8, 7], [8, 8], [7, 8]);
    for (let i = 9; i < 15; i++) fmtCells.push([14 - i, 8]);
    for (let i = 0; i < 8; i++) fmtCells.push([size - 1 - i, 8]);
    for (let i = 8; i < 15; i++) fmtCells.push([8, size - 15 + i]);
    fmtCells.push([8, size - 8]);
    fmtCells.forEach(([x, y]) => set(x, y, 0));

    // 放数据
    const cw = buildCodewords(bytes, v);
    const bits = [];
    for (const b of cw) for (let i = 7; i >= 0; i--) bits.push((b >>> i) & 1);
    let idx = 0, right = size - 1, upward = true;
    while (right >= 1) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j, y = upward ? (size - 1 - vert) : vert;
          if (!fn[y][x]) {
            let bit = idx < bits.length ? bits[idx++] : 0;   // 余量补 0（标准做法）
            bit ^= ((x + y) % 2 === 0) ? 1 : 0;   // mask 0：(x+y) 为偶则翻转
            m[y][x] = bit;
          }
        }
      }
      upward = !upward; right -= 2;
    }

    // 格式信息（纠错级 L = 01，mask = 0）
    const ec = 1;                                  // L 的两位编码是 01
    const fmtData = (ec << 3) | 0;
    let rem = fmtData;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ (((rem >>> 9) & 1) * 0x537);
    const fmt = ((fmtData << 10) | rem) ^ 0x5412;
    const fb = i => (fmt >>> i) & 1;
    const order = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8],
                   [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    for (let i = 0; i < 15; i++) { const [x, y] = order[i]; m[y][x] = fb(i); }
    for (let i = 0; i < 8; i++) m[8][size - 1 - i] = fb(i);
    for (let i = 8; i < 15; i++) m[size - 15 + i][8] = fb(i);
    m[size - 8][8] = 1;

    return { v: v, size: size, m: m };
  }

  /* SVG：一个模块一个 rect，比位图打印清楚 */
  function svg(text, opt) {
    opt = opt || {};
    const q = encode(text, opt);
    const s = q.size + 8, scale = opt.scale || 1;
    let d = "";
    for (let y = 0; y < q.size; y++) for (let x = 0; x < q.size; x++) {
      if (q.m[y][x]) d += "M" + (x + 4) + "," + (y + 4) + "h1v1h-1z";
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + s + " " + s +
      '" shape-rendering="crispEdges" width="' + (opt.width || 300) + '" height="' + (opt.width || 300) + '">' +
      '<rect width="' + s + '" height="' + s + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }

  global.QR = { encode: encode, svg: svg, pickVersion: pickVersion, _rem: remainder, _div: divisor };
})(typeof window !== "undefined" ? window : globalThis);
