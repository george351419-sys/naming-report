// 精算内核：把 bazi_core 放进 Pyodide 跑，结果与命令行 Python 完全一致
(function (global) {
  const PY_BOOT = `
import sys, json
sys.path.insert(0, "/src")
from bazi_core.paipan import analyze_birth

WX = ("木", "火", "土", "金", "水")

def _run(q):
    d = json.loads(q)
    kw = dict(y=d["y"], m=d["m"], d=d["d"], h=d["h"], minute=d.get("mi") or 0, sex=d.get("sex") or "female")
    out = analyze_birth(**kw)
    if not out.get("ok", True):
        return json.dumps({"ok": False, "error": str(out.get("error"))}, ensure_ascii=False)
    fin = out.get("final_xiyong") or {}
    favored = list(fin.get("favored") or [])
    caution = [w for w in (fin.get("caution") or []) if w not in favored]
    disliked = [w for w in (fin.get("disliked") or []) if w not in favored]
    prim = fin.get("primary_wuxings") or ([favored[0]] if favored else [])
    pw = prim[0] if prim else ""
    if pw and pw in favored:
        favored = [pw] + [w for w in favored if w != pw]
    weights = {w: 0.3 for w in WX}
    for i, w in enumerate(favored):
        weights[w] = (1.0, 0.8, 0.7)[i] if i < 3 else 0.7
    for w in caution:
        weights[w] = -0.4
    for w in disliked:
        weights[w] = -1.0
    meta = out.get("paipan_meta") or {}
    ws = out.get("wangshuai") or {}
    gj = out.get("geju") or {}
    th = out.get("tiaohou") or {}
    return json.dumps({
        "ok": True,
        "bazi": meta.get("八字", ""),
        "dayGan": out.get("day_gan", ""), "dayWx": out.get("day_wuxing", ""),
        "tag": ws.get("tag", ""), "geju": gj.get("main_ge_name", ""),
        "favored": favored, "caution": caution, "disliked": disliked,
        "neutral": list(fin.get("neutral") or []),
        "tiaohou": list(th.get("yongshen") or []),
        "weights": weights,
        "status": fin.get("decision_status", ""),
        "confidence": float(out.get("confidence") or 0.0),
        "version": out.get("engine_version", ""),
        "warnings": out.get("paipan_warnings") or [],
    }, ensure_ascii=False)
`;

  let py = null, ready = false, bootError = null;

  async function boot(onStep) {
    if (ready) return;
    const step = (t) => { if (onStep) onStep(t); };
    step("加载计算内核（WebAssembly，约 13MB，仅首次）…");
    py = await loadPyodide({ indexURL: "lib/pyodide/" });
    step("加载时区数据…");
    await py.loadPackage("tzdata", { messageCallback: () => {} });
    step("装载 bazi_core 与 lunar_python 源码…");
    const bundle = await (await fetch("py_src.json")).json();
    for (const p in bundle) {
      const dir = p.split("/").slice(0, -1).join("/");
      py.FS.mkdirTree("/src/" + dir);
      py.FS.writeFile("/src/" + p, bundle[p]);
    }
    step("初始化排盘模块…");
    py.runPython(PY_BOOT);
    ready = true;
  }

  function analyze(y, m, d, h, mi, sex) {
    if (!ready) throw new Error("内核未就绪");
    py.globals.set("_q", JSON.stringify({ y, m, d, h, mi, sex }));
    const r = JSON.parse(py.runPython("_run(_q)"));
    if (!r.ok) throw new Error(r.error || "排盘失败");
    return r;
  }

  global.KERNEL = { boot, analyze, get ready() { return ready; }, get error() { return bootError; } };
})(typeof window !== "undefined" ? window : globalThis);
