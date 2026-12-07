const IC = {
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="11" width="14" height="10" rx="2"/><path class="sh" d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  trash:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  ok: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 13l4 4L19 7"/></svg>',
  text: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M5 6h14M12 6v13"/></svg>',
};
const COLORS = ["#e0302b", "#2f62d8", "#3cb043", "#1a1a1a", "#a3a3a3", "#e9a400", "#8a4fd1"];
const TYPES = [
  ["tela", "Tela"],
  ["card", "Cartão"],
  ["nota", "Nota"],
  ["lock", "Bloqueado"],
];
const esc = (s) =>
  String(s ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const $ = (id) => document.getElementById(id);
const uid = () => "n" + Math.random().toString(36).slice(2, 8);
const config = JSON.parse(document.getElementById("config").textContent);
let D = config.roadmap;
if (D.logo) {
  $("project-logo").src = D.logo;
  $("project-logo").hidden = false;
}
let sel = null,
  selE = null,
  editing = null,
  draftCheck = null,
  undo = [],
  redo = [],
  changes = 0,
  confirmed = 0,
  saving = false;
const notify = (message) =>
  parent.postMessage({ ...message, channel: config.channel }, config.parentOrigin);
const vp = $("vp"),
  W = $("world"),
  SV = $("wires"),
  CARDS = $("cards"),
  LABS = $("labs");
function applyProjectColors() {
  const colors = D.colors ?? config.defaultColors;
  const root = document.documentElement;
  root.toggleAttribute("data-project-colors", Boolean(D.colors) || !D.logo);
  root.style.setProperty("--project-background", colors.background);
  root.style.setProperty("--project-accent", colors.accent);
  notify({ type: "colors", colors });
}
let v = { x: 0, y: 0, k: 1 };
const N = (id) => D.nodes.find((n) => n.id === id);
const el = Object.create(null);
const snapshot = () => {
  undo.push(JSON.stringify(D));
  if (undo.length > 80) undo.shift();
  redo = [];
  syncBtns();
};
const changed = () => {
  changes++;
  $("state").textContent = "Alterações não salvas";
  notify({ type: "dirty" });
  syncBtns();
};
document.addEventListener("input", (event) => {
  if (editing && editing.contains(event.target)) changed();
});
function syncBtns() {
  $("undo").disabled = !undo.length;
  $("redo").disabled = !redo.length;
  $("save").hidden = false;
  $("save").disabled = saving || confirmed === changes;
}

/* numbering: follow seq chain from root, then remaining telas */
function numbers() {
  const m = Object.create(null);
  let c = 1,
    cur = "root",
    seen = new Set();
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const n = N(cur);
    if (n && n.type === "tela") m[cur] = c++;
    const e = D.edges.find((e) => e.a === cur && e.k === "seq");
    cur = e ? e.b : null;
  }
  D.nodes.forEach((n) => {
    if (n.type === "tela" && !m[n.id]) m[n.id] = c++;
  });
  return m;
}

// A linha em digitação só entra no roadmap e no histórico quando recebe texto.
function checklistRows(n) {
  const saved = n.checks ?? [];
  return draftCheck?.cardId === n.id ? [...saved, draftCheck.item] : saved;
}

function cardHTML(n, num) {
  const tx = `<span class="tx" data-f="t" data-ph="Título">${esc(n.t)}</span>`;
  let h = "";
  if (n.type === "lock") {
    const has = !!(
      n.d ||
      (n.items || []).length ||
      (n.checks || []).length ||
      (n.imgs || []).length ||
      n.legend
    );
    h = `<h3><span class="pad">${IC.lock}</span>${tx}</h3><div class="lk-note">${has ? "Conteúdo bloqueado" : "Conteúdo ainda não liberado"}</div><div class="ghost"><i style="width:88%"></i><i style="width:64%"></i>${has ? '<i style="width:76%"></i>' : ""}</div>`;
  } else h = `<h3>${n.type === "tela" ? `<span class="num">${num || ""}</span>` : ""}${tx}</h3>`;
  if (n.type !== "lock") {
    h += `<div class="d" data-f="d" data-ph="Descrição">${esc(n.d || "")}</div>`;
    if (n.legend)
      h += `<div class="leg">${n.legend.map((l, i) => `<div><button class="dotc" data-dot="${i}" style="background:${esc(l.c)}" aria-label="Trocar cor"></button><span class="lt" data-f="leg.${i}" data-ph="Situação">${esc(l.t)}</span></div>`).join("")}</div><button class="legadd" data-legadd>+ cor</button>`;
    else
      h += `<div class="its" data-f="items" data-ph="Itens, um por linha">${(n.items || []).map((t) => `<div>${esc(t)}</div>`).join("")}</div>`;
    const rows = checklistRows(n);
    if (rows.length) {
      const total = n.checks?.length ?? 0;
      const done = rows.filter((item) => item.done).length;
      const pc = total ? Math.round((done / total) * 100) : 0;
      h += `<div class="chk"><div class="ck-head"><span>Checklist</span><b>${done}/${total}</b></div><div class="ck-bar"><i style="width:${pc}%"></i></div>${rows.map((c, i) => `<div class="ck${c.done ? " done" : ""}"><button class="box" data-ck="${i}" role="checkbox" aria-checked="${!!c.done}" aria-label="Marcar tarefa">${IC.ok}</button><span class="ckt" data-f="ck.${i}" data-ph="Tarefa">${esc(c.t)}</span><button class="ckx" data-ckx="${i}" aria-label="Remover tarefa">${IC.x}</button></div>`).join("")}<button class="legadd" data-ckadd>+ tarefa</button></div>`;
    }
    if (n.imgs && n.imgs.length)
      h += `<div class="shots">${n.imgs.map((src, i) => `<img src="${esc(src)}" data-zoom="${i}" alt="Imagem do cartão" draggable="false">`).join("")}</div>`;
    if (n.type === "root" && n.chip) h += `<span class="chip" data-f="chip">${esc(n.chip)}</span>`;
  }
  return h;
}

function render() {
  const nums = numbers();
  const ids = new Set(D.nodes.map((n) => n.id));
  Object.keys(el).forEach((id) => {
    if (!ids.has(id)) {
      el[id].remove();
      delete el[id];
    }
  });
  D.nodes.forEach((n) => {
    let d = el[n.id];
    if (!d) {
      d = document.createElement("div");
      d.dataset.id = n.id;
      CARDS.appendChild(d);
      el[n.id] = d;
    }
    if (!(editing && editing.closest(".n") === d)) {
      const html = cardHTML(n, nums[n.id]);
      if (d._h !== html) {
        d.innerHTML = html;
        d._h = html;
      }
    }
    d.className = "n t-" + n.type + (sel === n.id ? " sel" : "");
    d.style.transform = `translate(${n.x}px,${n.y}px)`;
    d.style.width = n.w ? n.w + "px" : "";
  });
  wires();
  toolbar();
  handles();
}
const box = (id) => {
  const n = N(id),
    d = el[id];
  return { x: n.x, y: n.y, w: d.offsetWidth, h: d.offsetHeight };
};
function route(A, B) {
  const ax = A.x + A.w / 2,
    ay = A.y + A.h / 2,
    bx = B.x + B.w / 2,
    by = B.y + B.h / 2,
    dx = bx - ax,
    dy = by - ay;
  let p1, p2, n1, n2;
  if (Math.abs(dy) > Math.abs(dx) * v.k) {
    if (dy > 0) {
      p1 = [ax, A.y + A.h];
      p2 = [bx, B.y];
      n1 = [0, 1];
      n2 = [0, -1];
    } else {
      p1 = [ax, A.y];
      p2 = [bx, B.y + B.h];
      n1 = [0, -1];
      n2 = [0, 1];
    }
  } else {
    if (dx > 0) {
      p1 = [A.x + A.w, ay];
      p2 = [B.x, by];
      n1 = [1, 0];
      n2 = [-1, 0];
    } else {
      p1 = [A.x, ay];
      p2 = [B.x + B.w, by];
      n1 = [-1, 0];
      n2 = [1, 0];
    }
  }
  const L = Math.max(36, Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / 2.2);
  return {
    d: `M${p1[0]} ${p1[1]} C${p1[0] + n1[0] * L} ${p1[1] + n1[1] * L},${p2[0] + n2[0] * L} ${p2[1] + n2[1] * L},${p2[0]} ${p2[1]}`,
    m: [(p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2],
    end: p2,
    n2,
  };
}
function wires() {
  const cs = getComputedStyle(document.documentElement),
    wire = cs.getPropertyValue("--wire").trim() || "#8fb17e",
    lime = "var(--connection-accent)";
  let s = `<defs><marker id="ar" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1L9 5L1 9" fill="none" stroke="${wire}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></marker></defs>`,
    l = "";
  D.edges.forEach((e, i) => {
    if (!N(e.a) || !N(e.b)) return;
    const r = route(box(e.a), box(e.b));
    const col = e.k === "rel" ? lime : wire;
    const isL = N(e.b).type === "lock";
    s += `<path class="e ${esc(e.k)}${selE === i ? " sel" : ""}" d="${r.d}" stroke="${col}" ${isL ? 'stroke-dasharray="3 6"' : ""} ${e.k === "seq" ? 'marker-end="url(#ar)"' : ""}/><path class="hit" data-e="${i}" d="${r.d}"/>`;
    l += `<div class="elab" data-el="${i}" style="left:${r.m[0]}px;top:${r.m[1]}px">${esc(e.l || "")}</div>`;
  });
  if (ghost) s += `<path class="ghostline" d="M${ghost[0]} ${ghost[1]} L${ghost[2]} ${ghost[3]}"/>`;
  SV.innerHTML = s;
  LABS.innerHTML = l;
}
let ghost = null;

/* view */
const apply = () => {
  W.style.transform = `translate(${v.x}px,${v.y}px) scale(${v.k})`;
  vp.style.backgroundPosition = `${v.x}px ${v.y}px`;
  vp.style.backgroundSize = `${24 * v.k}px ${24 * v.k}px`;
  $("zv").textContent = Math.round(v.k * 100) + "%";
  toolbar();
  handles();
};
const zoomAt = (k, cx, cy) => {
  k = Math.min(2.5, Math.max(0.2, k));
  v.x = cx - ((cx - v.x) * k) / v.k;
  v.y = cy - ((cy - v.y) * k) / v.k;
  v.k = k;
  apply();
};
function bounds() {
  let a = 1e9,
    b = 1e9,
    c = -1e9,
    d = -1e9;
  D.nodes.forEach((n) => {
    const B = box(n.id);
    a = Math.min(a, B.x);
    b = Math.min(b, B.y);
    c = Math.max(c, B.x + B.w);
    d = Math.max(d, B.y + B.h);
  });
  return { a, b, c, d };
}
let viewportWidth = 0,
  viewportHeight = 0;
function fit(focusRoot = false) {
  // A rota pode montar o iframe oculto antes de o navegador medir os cartões.
  if (!innerWidth || !innerHeight || !box("root").w) return;
  const { a, b, c, d } = bounds(),
    top = Math.min(86, innerHeight / 4),
    bot = Math.min(80, innerHeight / 4),
    pad = Math.min(innerWidth < 600 ? 16 : 56, innerWidth / 4);
  const k = Math.min(1.1, (innerWidth - pad * 2) / (c - a), (innerHeight - top - bot) / (d - b));
  if (!Number.isFinite(k) || k <= 0) return;
  viewportWidth = innerWidth;
  viewportHeight = innerHeight;
  if (focusRoot && k < 0.75) {
    const r = box("root");
    v.k = Math.min(1, (innerWidth - pad * 2) / r.w);
    v.x = innerWidth / 2 - (r.x + r.w / 2) * v.k;
    v.y = top + 10 - r.y * v.k;
    return apply();
  }
  v.k = k;
  v.x = (innerWidth - (c - a) * k) / 2 - a * k;
  v.y = top + (innerHeight - top - bot - (d - b) * k) / 2 - b * k;
  apply();
}
const toWorld = (cx, cy) => [(cx - v.x) / v.k, (cy - v.y) / v.k];

/* auto layout: seq edges form the trunk; branches open to the side and keep growing outward */
function layout(dir) {
  const V = dir !== "h",
    GM = V ? 44 : 60,
    GB = V ? 70 : 44,
    GS = V ? 22 : 24;
  const dim = (id) => {
    const B = box(id);
    return V ? { m: B.h, b: B.w } : { m: B.w, b: B.h };
  };
  const kids = (id, k) =>
    D.edges
      .filter((e) => e.a === id && (k === "seq" ? e.k === "seq" : e.k === "br"))
      .map((e) => e.b);
  const seen = new Set(["root"]),
    memo = Object.create(null);
  function sub(id) {
    const d = dim(id),
      cs = kids(id, "br").filter((c) => !seen.has(c));
    cs.forEach((c) => seen.add(c));
    const ss = cs.map(sub);
    const span = ss.reduce((a, x) => a + x.span, 0) + GS * Math.max(0, ss.length - 1);
    return (memo[id] = {
      d,
      cs,
      ss,
      cspan: span,
      span: Math.max(d.m, span),
      ext: d.b + (ss.length ? GB + Math.max(...ss.map((x) => x.ext)) : 0),
    });
  }
  function placeSub(id, b0, m0) {
    const s = memo[id],
      n = N(id),
      mm = m0 + (s.span - s.d.m) / 2;
    V
      ? ((n.x = Math.round(b0)), (n.y = Math.round(mm)))
      : ((n.x = Math.round(mm)), (n.y = Math.round(b0)));
    let cur = m0 + (s.span - s.cspan) / 2;
    s.cs.forEach((c, i) => {
      placeSub(c, b0 + s.d.b + GB, cur);
      cur += s.ss[i].span + GS;
    });
  }
  const trunk = [];
  let cur = "root";
  while (cur) {
    trunk.push(cur);
    const nx = kids(cur, "seq").find((x) => !seen.has(x));
    if (nx) {
      seen.add(nx);
      cur = nx;
    } else cur = null;
  }
  const segs = trunk.map((t) => {
    const d = dim(t),
      bs = kids(t, "br").filter((c) => !seen.has(c));
    bs.forEach((c) => seen.add(c));
    const ss = bs.map(sub);
    const bspan = ss.reduce((a, x) => a + x.span, 0) + GS * Math.max(0, ss.length - 1);
    return { t, d, bs, ss, bspan, span: Math.max(d.m, bspan) };
  });
  const axisB = Math.max(...segs.map((g) => g.d.b)) / 2,
    r = N("root"),
    o = V
      ? { b: r.x + dim("root").b / 2 - axisB, m: r.y }
      : { b: r.y + dim("root").b / 2 - axisB, m: r.x };
  let m = o.m;
  segs.forEach((g) => {
    const n = N(g.t),
      tm = m + ((g.span - g.d.m) / 2) * 0;
    const tb = o.b + axisB - g.d.b / 2;
    V
      ? ((n.x = Math.round(tb)), (n.y = Math.round(tm)))
      : ((n.x = Math.round(tm)), (n.y = Math.round(tb)));
    let c = m;
    g.bs.forEach((b, i) => {
      placeSub(b, o.b + axisB * 2 + GB, c);
      c += g.ss[i].span + GS;
    });
    m += g.span + GM;
  });
  const bb = bounds();
  D.nodes.forEach((n) => {
    if (!seen.has(n.id)) {
      V ? (n.x = bb.c + 90) : (n.y = bb.d + 90);
    }
  });
}

/* toolbar over selected card */
function toolbar() {
  const tb = $("tb");
  if (selE !== null && D.edges[selE]) {
    const e = D.edges[selE],
      r = route(box(e.a), box(e.b));
    tb.innerHTML =
      [
        ["seq", "Sequência"],
        ["br", "Galho"],
        ["rel", "Vínculo"],
      ]
        .map(([k, l]) => `<button data-ek="${k}" aria-pressed="${e.k === k}">${l}</button>`)
        .join("") +
      `<span class="sep"></span><button data-elab>${IC.text}Texto</button><button class="del" data-edel>${IC.trash}</button>`;
    tb.hidden = false;
    tb.style.left = r.m[0] * v.k + v.x + "px";
    tb.style.top = r.m[1] * v.k + v.y - 14 + "px";
    return;
  }
  if (!sel || !N(sel)) {
    tb.hidden = true;
    return;
  }
  const n = N(sel),
    B = box(sel);
  let h = "";
  if (n.type === "root")
    h = `<button data-act="edit">${IC.text}Editar</button><button data-act="items">Itens</button><button data-act="check">Checklist</button><button data-act="img">Imagem</button>`;
  else if (n.type === "lock")
    h = `<button data-act="edit">${IC.text}Título</button><button data-act="unlock">${IC.lock}Liberar</button><span class="sep"></span>${TYPES.map(([k, l]) => `<button data-type="${k}" aria-pressed="${n.type === k}">${l}</button>`).join("")}<span class="sep"></span><button class="del" data-act="del" aria-label="Excluir">${IC.trash}</button>`;
  else
    h =
      `<button data-act="edit">${IC.text}Editar</button><span class="sep"></span>` +
      TYPES.map(
        ([k, l]) => `<button data-type="${k}" aria-pressed="${n.type === k}">${l}</button>`,
      ).join("") +
      `<span class="sep"></span><button data-act="check" aria-pressed="${!!(n.checks && n.checks.length)}">Checklist</button><button data-act="legend" aria-pressed="${!!n.legend}">Cores</button><button data-act="img">Imagem</button><button class="del" data-act="del" aria-label="Excluir">${IC.trash}</button>`;
  tb.innerHTML = h;
  tb.hidden = false;
  tb.style.left = (B.x + B.w / 2) * v.k + v.x + "px";
  tb.style.top = Math.max(84 + tb.offsetHeight, B.y * v.k + v.y - 12) + "px";
}
let hdEls = [];
function handles() {
  hdEls.forEach((h) => h.remove());
  hdEls = [];
  if (!sel || !N(sel) || editing) return;
  const B = box(sel);
  const o = 20 / v.k;
  [
    ["t", B.x + B.w / 2, B.y - o],
    ["r", B.x + B.w + o, B.y + B.h / 2],
    ["b", B.x + B.w / 2, B.y + B.h + o],
    ["l", B.x - o, B.y + B.h / 2],
  ].forEach(([s, x, y]) => {
    const h = document.createElement("button");
    h.className = "hd";
    h.dataset.side = s;
    h.innerHTML = IC.plus;
    h.setAttribute("aria-label", "Criar ou ligar cartão");
    h.style.left = x - 15 + "px";
    h.style.top = y - 15 + "px";
    h.style.scale = String(1 / v.k);
    W.appendChild(h);
    hdEls.push(h);
  });
  const g = document.createElement("button");
  g.className = "rs";
  g.title = "Arraste para alargar · duplo clique volta ao tamanho padrão";
  g.setAttribute("aria-label", "Alargar cartão");
  g.innerHTML =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 7l-5 5 5 5M16 7l5 5-5 5"/></svg>';
  g.style.left = B.x + B.w + o - 11 + "px";
  g.style.top = B.y + B.h + o - 11 + "px";
  g.style.scale = String(1 / v.k);
  W.appendChild(g);
  hdEls.push(g);
}

/* ops */
function addNode(x, y, from, side, k) {
  stopEdit();
  snapshot();
  const n = {
    id: uid(),
    type: "card",
    t: "",
    d: "",
    items: [],
    x: Math.round(x),
    y: Math.round(y),
  };
  D.nodes.push(n);
  if (from) D.edges.push({ a: from, b: n.id, k: k || "br" });
  sel = n.id;
  selE = null;
  render();
  changed();
  startEdit(el[n.id].querySelector("[data-f=t]"));
  return n;
}
function childOf(id, side) {
  const B = box(id),
    g = 70;
  const p = {
    t: [B.x, B.y - g - 110],
    r: [B.x + B.w + g, B.y],
    b: [B.x + (B.w - 280) / 2, B.y + B.h + g],
    l: [B.x - 280 - g, B.y],
  }[side];
  return addNode(p[0], p[1], id, side);
}
function del(id) {
  if (id === "root") {
    toast("O cartão principal não pode ser apagado");
    return;
  }
  snapshot();
  D.nodes = D.nodes.filter((n) => n.id !== id);
  // keep the trunk: reconnect seq around the deleted card
  const inS = D.edges.find((e) => e.b === id && e.k === "seq"),
    outS = D.edges.find((e) => e.a === id && e.k === "seq");
  D.edges = D.edges.filter((e) => e.a !== id && e.b !== id);
  if (inS && outS) D.edges.push({ a: inS.a, b: outS.b, k: "seq" });
  sel = null;
  render();
  changed();
}
function startEdit(f, cx, cy) {
  if (!f) return;
  stopEdit();
  editing = f;
  f.contentEditable = "true";
  f.classList.add("ed");
  f._b = f.innerHTML;
  handles();
  f.focus();
  let r = null;
  if (cx !== undefined && document.caretRangeFromPoint) {
    r = document.caretRangeFromPoint(cx, cy);
    if (r && !f.contains(r.startContainer)) r = null;
  }
  if (!r && cx !== undefined && document.caretPositionFromPoint) {
    const p = document.caretPositionFromPoint(cx, cy);
    if (p && f.contains(p.offsetNode)) {
      r = document.createRange();
      r.setStart(p.offsetNode, p.offset);
    }
  }
  if (!r) {
    r = document.createRange();
    r.selectNodeContents(f);
    r.collapse(false);
  } else r.collapse(true);
  const s = getSelection();
  s.removeAllRanges();
  s.addRange(r);
}
function stopEdit(cancel) {
  const f = editing;
  if (!f) return;
  editing = null;
  f.contentEditable = "false";
  f.classList.remove("ed");
  const host = f.closest(".n");
  if (host) host._h = null;
  if (cancel) {
    f.innerHTML = f._b;
    if (f.dataset.f?.startsWith("ck.")) draftCheck = null;
    render();
    return;
  }
  if (f.classList.contains("elab")) {
    const i = +f.dataset.el;
    const t = f.innerText.replace(/\s+/g, " ").trim();
    if (t !== (D.edges[i].l || "")) {
      snapshot();
      D.edges[i].l = t;
      changed();
    }
    render();
    return;
  }
  const n = N(f.closest(".n").dataset.id),
    k = f.dataset.f;
  if (!n) return;
  let val;
  if (k === "items")
    val = f.innerText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  else if (k === "d")
    val = f.innerText
      .replace(/\u00a0/g, " ")
      .replace(/[ \t]+\n/g, "\n")
      .replace(/^\n+|\s+$/g, "");
  else val = f.innerText.replace(/\s+/g, " ").trim();
  if (k.startsWith("ck.")) {
    const index = Number(k.slice(3));
    if (draftCheck?.cardId === n.id) {
      const { item } = draftCheck;
      draftCheck = null;
      if (val) {
        snapshot();
        item.t = val;
        (n.checks ??= []).push(item);
        changed();
      }
    } else if (n.checks?.[index] && (val !== n.checks[index].t || !val)) {
      snapshot();
      if (val) n.checks[index].t = val;
      else n.checks.splice(index, 1);
      changed();
    }
    render();
    return;
  }
  const old =
    k === "items"
      ? n.items || []
      : k.startsWith("leg.")
        ? n.legend[+k.split(".")[1]].t
        : n[k] || "";
  if (JSON.stringify(old) !== JSON.stringify(val)) {
    snapshot();
    if (k.startsWith("leg.")) {
      const i = +k.split(".")[1];
      if (val) n.legend[i].t = val;
      else n.legend.splice(i, 1);
    } else n[k] = val;
    changed();
  }
  render();
}

/* pointer */
let drag = null;
const pts = new Map();
let pinch = null,
  lastTap = 0;
vp.addEventListener("pointerdown", (e) => {
  if (editing && e.target.closest(".ed")) return;
  // Os botões de checklist confirmam a edição no click, quando o alvo já é conhecido.
  if (e.target.closest("[data-ck], [data-ckx], [data-ckadd]")) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 2) {
    const [a, b] = [...pts.values()];
    pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), k: v.k };
    drag = null;
    return;
  }
  const card = e.target.closest(".n");
  let field = e.target.closest("[data-f]");
  if (editing) {
    // Confirmar um campo recria o HTML do cartão. Recupere o campo que foi tocado.
    const key = field?.dataset.f;
    const item = key?.startsWith("ck.") && checklistRows(N(card.dataset.id))[Number(key.slice(3))];
    stopEdit();
    if (card && key) {
      const nextKey = item ? "ck." + checklistRows(N(card.dataset.id)).indexOf(item) : key;
      field = card.querySelector(`[data-f="${nextKey}"]`);
    }
  }
  const rs = e.target.closest(".rs");
  if (rs && sel) {
    drag = {
      t: "rs",
      id: sel,
      sx: e.clientX,
      sy: e.clientY,
      ow: box(sel).w,
      m: false,
      snap: JSON.stringify(D),
    };
    vp.setPointerCapture(e.pointerId);
    return;
  }
  const hd = e.target.closest(".hd"),
    hit = e.target.closest(".hit");
  if (e.target.closest(".dotc,[data-legadd]")) return;
  if (hd) {
    drag = { t: "link", from: sel, side: hd.dataset.side, sx: e.clientX, sy: e.clientY, m: false };
  } else if (card) {
    const id = card.dataset.id,
      wasSel = sel === id && selE === null;
    if (!wasSel) {
      sel = id;
      selE = null;
      render();
    }
    const n = N(id);
    const z = e.target.closest("[data-zoom]");
    drag = {
      wasSel,
      field,
      t: "card",
      id,
      sx: e.clientX,
      sy: e.clientY,
      ox: n.x,
      oy: n.y,
      m: false,
      snap: JSON.stringify(D),
      zoom: z ? +z.dataset.zoom : undefined,
    };
  } else if (hit) {
    selE = +hit.dataset.e;
    sel = null;
    render();
    drag = null;
    return;
  } else {
    drag = { t: "pan", sx: e.clientX, sy: e.clientY, ox: v.x, oy: v.y, m: false };
    const now = Date.now();
    if (now - lastTap < 320 && e.pointerType !== "mouse") {
      const [x, y] = toWorld(e.clientX, e.clientY);
      addNode(x - 140, y - 30);
      drag = null;
      return;
    }
    lastTap = now;
  }
  vp.setPointerCapture(e.pointerId);
});
vp.addEventListener("pointermove", (e) => {
  if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && pts.size === 2) {
    const [a, b] = [...pts.values()];
    zoomAt(
      (pinch.k * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.d,
      (a.x + b.x) / 2,
      (a.y + b.y) / 2,
    );
    return;
  }
  if (!drag) return;
  const dx = e.clientX - drag.sx,
    dy = e.clientY - drag.sy;
  if (!drag.m && Math.abs(dx) + Math.abs(dy) > 4) drag.m = true;
  if (!drag.m) return;
  if (drag.t === "card") {
    const n = N(drag.id);
    n.x = Math.round(drag.ox + dx / v.k);
    n.y = Math.round(drag.oy + dy / v.k);
    el[n.id].style.transform = `translate(${n.x}px,${n.y}px)`;
    el[n.id].classList.add("drag");
    wires();
    toolbar();
    handles();
  } else if (drag.t === "rs") {
    const n = N(drag.id);
    n.w = Math.max(200, Math.min(1100, Math.round(drag.ow + dx / v.k)));
    el[n.id].style.width = n.w + "px";
    wires();
    toolbar();
    handles();
  } else if (drag.t === "pan") {
    vp.classList.add("pan");
    v.x = drag.ox + dx;
    v.y = drag.oy + dy;
    apply();
  } else if (drag.t === "link") {
    const B = box(drag.from),
      [wx, wy] = toWorld(e.clientX, e.clientY);
    const o = {
      t: [B.x + B.w / 2, B.y],
      r: [B.x + B.w, B.y + B.h / 2],
      b: [B.x + B.w / 2, B.y + B.h],
      l: [B.x, B.y + B.h / 2],
    }[drag.side];
    ghost = [o[0], o[1], wx, wy];
    document.querySelectorAll(".n.drop").forEach((x) => x.classList.remove("drop"));
    const t = document.elementFromPoint(e.clientX, e.clientY),
      c = t && t.closest(".n");
    if (c && c.dataset.id !== drag.from) c.classList.add("drop");
    wires();
  }
});
const up = (e) => {
  pts.delete(e.pointerId);
  if (pts.size < 2) pinch = null;
  if (!drag) return;
  const d = drag;
  drag = null;
  vp.classList.remove("pan");
  if (d.t === "rs") {
    if (d.m) {
      undo.push(d.snap);
      redo = [];
      changed();
    }
    return;
  }
  if (d.t === "card") {
    el[d.id] && el[d.id].classList.remove("drag");
    if (d.m) {
      undo.push(d.snap);
      redo = [];
      changed();
    } else if (d.zoom !== undefined) openLB(d.id, d.zoom);
    else if (d.wasSel) {
      const f = d.field && d.field.isConnected ? d.field : null;
      if (f && (N(d.id).type !== "lock" || f.dataset.f === "t")) startEdit(f, e.clientX, e.clientY);
      else if (N(d.id).type === "lock") shake(el[d.id]);
    }
  } else if (d.t === "pan" && !d.m) {
    if (sel || selE !== null) {
      sel = null;
      selE = null;
      render();
    }
  } else if (d.t === "link") {
    ghost = null;
    document.querySelectorAll(".n.drop").forEach((x) => x.classList.remove("drop"));
    if (!d.m) {
      childOf(d.from, d.side);
      return;
    }
    const t = document.elementFromPoint(e.clientX, e.clientY),
      c = t && t.closest(".n");
    if (c && c.dataset.id !== d.from) {
      if (!D.edges.some((x) => x.a === d.from && x.b === c.dataset.id)) {
        snapshot();
        D.edges.push({ a: d.from, b: c.dataset.id, k: "br" });
        changed();
        toast("Cartões ligados", IC.ok);
      }
      render();
    } else {
      const [x, y] = toWorld(e.clientX, e.clientY);
      addNode(x - 140, y - 24, d.from, d.side);
    }
  }
};
vp.addEventListener("pointerup", up);
vp.addEventListener("pointercancel", up);
vp.addEventListener(
  "wheel",
  (e) => {
    if (editing) return;
    e.preventDefault();
    if (e.ctrlKey || e.metaKey || (Math.abs(e.deltaY) >= 50 && !e.deltaX))
      zoomAt(v.k * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
    else {
      v.x -= e.deltaX;
      v.y -= e.deltaY;
      apply();
    }
  },
  { passive: false },
);
vp.addEventListener("dblclick", (e) => {
  if (editing || e.target.closest("[data-ck], [data-ckx], [data-ckadd]")) return;
  const rs = e.target.closest(".rs");
  if (rs && sel) {
    const n = N(sel);
    if (n.w) {
      snapshot();
      delete n.w;
      changed();
      render();
    }
    return;
  }
  const lab = e.target.closest(".elab");
  if (lab) {
    startEdit(lab);
    return;
  }
  const hit = e.target.closest(".hit");
  if (hit) {
    const i = +hit.dataset.e;
    render();
    startEdit(LABS.querySelector(`[data-el="${i}"]`));
    return;
  }
  const f = e.target.closest("[data-f]"),
    card = e.target.closest(".n");
  if (card) {
    const n = N(card.dataset.id);
    if (n.type === "lock" && !(f && f.dataset.f === "t")) {
      shake(card);
      return;
    }
    startEdit(
      f || card.querySelector("[data-f=t]"),
      f ? e.clientX : undefined,
      f ? e.clientY : undefined,
    );
    return;
  }
  const [x, y] = toWorld(e.clientX, e.clientY);
  addNode(x - 140, y - 30);
});
vp.addEventListener("click", (e) => {
  const dot = e.target.closest(".dotc");
  if (dot) {
    const n = N(dot.closest(".n").dataset.id),
      i = +dot.dataset.dot;
    snapshot();
    n.legend[i].c = COLORS[(COLORS.indexOf(n.legend[i].c) + 1) % COLORS.length];
    changed();
    render();
    return;
  }
  const control = e.target.closest("[data-ck], [data-ckx], [data-ckadd]");
  if (control) {
    const n = N(control.closest(".n").dataset.id);
    if (control.hasAttribute("data-ckadd")) return addCheck(n.id);
    const remove = control.hasAttribute("data-ckx");
    const item = checklistRows(n)[Number(remove ? control.dataset.ckx : control.dataset.ck)];
    stopEdit(remove && item === draftCheck?.item);
    const index = n.checks?.indexOf(item) ?? -1;
    if (index === -1) return;
    snapshot();
    if (remove) n.checks.splice(index, 1);
    else item.done = !item.done;
    changed();
    render();
    return;
  }
  if (e.target.closest("[data-legadd]")) {
    const n = N(e.target.closest(".n").dataset.id);
    snapshot();
    n.legend.push({ c: COLORS[n.legend.length % COLORS.length], t: "" });
    changed();
    render();
    startEdit(el[n.id].querySelector(`[data-f="leg.${n.legend.length - 1}"]`));
  }
});
function readImg(file) {
  return new Promise((ok, no) => {
    const fr = new FileReader();
    fr.onerror = no;
    fr.onload = () => {
      const im = new Image();
      im.onerror = no;
      im.onload = () => {
        const w = Math.min(1100, im.width),
          h = Math.round((im.height * w) / im.width),
          c = document.createElement("canvas");
        c.width = w;
        c.height = h;
        const g = c.getContext("2d");
        g.fillStyle = "#fff";
        g.fillRect(0, 0, w, h);
        g.drawImage(im, 0, 0, w, h);
        ok(c.toDataURL("image/jpeg", 0.8));
      };
      im.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}
async function addImg(id, file, at) {
  if (!file || !/^image\//.test(file.type)) {
    toast("Esse arquivo não é uma imagem");
    return;
  }
  let src;
  try {
    src = await readImg(file);
  } catch (e) {
    toast("Não deu para abrir essa imagem");
    return;
  }
  snapshot();
  let n = id ? N(id) : null;
  if (!n) {
    n = {
      id: uid(),
      type: "card",
      t: "Print",
      d: "",
      items: [],
      x: Math.round(at[0] - 140),
      y: Math.round(at[1] - 40),
    };
    D.nodes.push(n);
  }
  (n.imgs = n.imgs || []).push(src);
  sel = n.id;
  selE = null;
  changed();
  render();
  toast("Imagem adicionada", IC.ok);
}
$("file").addEventListener("change", (e) => {
  const f = e.target.files[0];
  if (f) addImg(e.target.dataset.for, f);
  e.target.value = "";
});
let lbAt = null;
function openLB(id, i) {
  const n = N(id);
  if (!n || !n.imgs || !n.imgs[i]) return;
  lbAt = { id, i };
  $("lbimg").src = n.imgs[i];
  $("lbdel").innerHTML = IC.trash + "Remover imagem";
  const lb = $("lb");
  lb.hidden = false;
  requestAnimationFrame(() => lb.classList.add("on"));
  $("lbx").focus();
}
function closeLB() {
  const lb = $("lb");
  lb.classList.remove("on");
  setTimeout(() => {
    lb.hidden = true;
    $("lbimg").removeAttribute("src");
  }, 180);
  lbAt = null;
}
$("lbx").onclick = closeLB;
$("lb").addEventListener("click", (e) => {
  if (e.target.classList.contains("lb-img") || e.target === $("lb")) closeLB();
});
$("lbdel").onclick = () => {
  if (!lbAt) return;
  const n = N(lbAt.id);
  snapshot();
  n.imgs.splice(lbAt.i, 1);
  changed();
  render();
  closeLB();
  toast("Imagem removida. Use Desfazer para voltar.");
};
vp.addEventListener("dragover", (e) => {
  if (![...e.dataTransfer.types].includes("Files")) return;
  e.preventDefault();
  document.querySelectorAll(".dropimg").forEach((x) => x.classList.remove("dropimg"));
  const c = e.target.closest && e.target.closest(".n");
  if (c) c.classList.add("dropimg");
});
vp.addEventListener("dragleave", (e) => {
  if (e.target.closest && e.target.closest(".n"))
    e.target.closest(".n").classList.remove("dropimg");
});
vp.addEventListener("drop", (e) => {
  e.preventDefault();
  document.querySelectorAll(".dropimg").forEach((x) => x.classList.remove("dropimg"));
  const f = e.dataTransfer.files[0];
  if (!f) return;
  const c = e.target.closest && e.target.closest(".n");
  addImg(c ? c.dataset.id : null, f, toWorld(e.clientX, e.clientY));
});
function addCheck(id) {
  stopEdit();
  const n = N(id);
  draftCheck = { cardId: id, item: { t: "", done: false } };
  sel = id;
  selE = null;
  render();
  startEdit(el[id].querySelector(`[data-f="ck.${n.checks?.length ?? 0}"]`));
}
function shake(c) {
  c.classList.remove("shake");
  void c.offsetWidth;
  c.classList.add("shake");
  toast("Conteúdo bloqueado. Selecione e use Liberar para abrir.", IC.lock);
}

$("tb").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  stopEdit();
  if (b.dataset.ek) {
    snapshot();
    D.edges[selE].k = b.dataset.ek;
    changed();
    render();
    return;
  }
  if (b.hasAttribute("data-elab")) {
    const i = selE;
    render();
    startEdit(LABS.querySelector(`[data-el="${i}"]`));
    return;
  }
  if (b.hasAttribute("data-edel")) {
    snapshot();
    D.edges.splice(selE, 1);
    selE = null;
    changed();
    render();
    return;
  }
  const n = N(sel);
  if (!n) return;
  if (b.dataset.type) {
    if (n.type === b.dataset.type) return;
    snapshot();
    if (b.dataset.type === "lock" && n.type !== "lock") n.was = n.type;
    n.type = b.dataset.type;
    changed();
    render();
    fitTb();
    return;
  }
  const a = b.dataset.act;
  if (a === "del") del(n.id);
  else if (a === "check") addCheck(n.id);
  else if (a === "edit") startEdit(el[n.id].querySelector("[data-f=t]"));
  else if (a === "img") {
    $("file").dataset.for = n.id;
    $("file").click();
  } else if (a === "items") startEdit(el[n.id].querySelector("[data-f=items]"));
  else if (a === "legend") {
    snapshot();
    if (n.legend) {
      n.items = n.legend.map((l) => l.t);
      delete n.legend;
    } else {
      n.legend = (n.items && n.items.length ? n.items : [""]).map((t, i) => ({
        c: COLORS[i % COLORS.length],
        t,
      }));
      n.items = [];
    }
    changed();
    render();
  } else if (a === "unlock") {
    const c = el[n.id];
    c.classList.add("opening");
    setTimeout(
      () => {
        snapshot();
        n.type = n.was || "tela";
        delete n.was;
        c.classList.remove("opening");
        changed();
        render();
        toast("Etapa liberada", IC.ok);
      },
      matchMedia("(prefers-reduced-motion:reduce)").matches ? 0 : 280,
    );
  }
});
const fitTb = () =>
  requestAnimationFrame(() => {
    wires();
    toolbar();
    handles();
  });

document.addEventListener("keydown", (e) => {
  if (e.isComposing || (e.key === "Enter" && e.target.closest("button"))) return;
  if (!$("lb").hidden) {
    if (e.key === "Escape") closeLB();
    return;
  }
  if (editing) {
    if (e.key === "Escape") {
      e.preventDefault();
      stopEdit(true);
    } else if (
      e.key === "Enter" &&
      editing.dataset.f &&
      editing.dataset.f.startsWith("ck.") &&
      !e.shiftKey
    ) {
      e.preventDefault();
      const cardId = editing.closest(".n").dataset.id;
      const hasText = editing.textContent.trim();
      stopEdit();
      if (hasText) addCheck(cardId);
    } else if (e.key === "Enter" && editing.dataset.f === "d" && !(e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      document.execCommand("insertLineBreak");
    } else if (
      e.key === "Enter" &&
      !(editing.dataset.f === "items" || editing.dataset.f === "d") &&
      !e.shiftKey
    ) {
      e.preventDefault();
      stopEdit();
    } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      stopEdit();
    } else if (e.key === "Tab") {
      e.preventDefault();
      const host = editing.closest(".n"),
        fs = [...host.querySelectorAll("[data-f]")],
        i = fs.indexOf(editing),
        nx = fs[(i + (e.shiftKey ? -1 : 1) + fs.length) % fs.length],
        key = nx.dataset.f,
        id = host.dataset.id;
      stopEdit();
      const t = el[id] && el[id].querySelector(`[data-f="${key}"]`);
      if (t) startEdit(t);
    }
    return;
  }
  if (e.key === "Escape") notify({ type: "escape" });
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "z") {
    e.preventDefault();
    e.shiftKey ? doRedo() : doUndo();
    return;
  }
  if (mod && e.key.toLowerCase() === "y") {
    e.preventDefault();
    doRedo();
    return;
  }
  if (selE !== null && (e.key === "Delete" || e.key === "Backspace")) {
    e.preventDefault();
    snapshot();
    D.edges.splice(selE, 1);
    selE = null;
    changed();
    render();
    return;
  }
  if (!sel) return;
  if (e.key === "Delete" || e.key === "Backspace") {
    e.preventDefault();
    del(sel);
  } else if (e.key === "Tab") {
    e.preventDefault();
    childOf(sel, D.dir === "h" ? "r" : "b");
  } else if (e.key === "Enter") {
    e.preventDefault();
    const p = D.edges.find((x) => x.b === sel && x.k !== "rel");
    if (p) {
      const B = box(sel);
      const s = D.dir === "h" ? [B.x, B.y + B.h + 30] : [B.x + B.w + 30, B.y];
      addNode(s[0], s[1], p.a, null, p.k === "seq" ? "br" : p.k);
    } else childOf(sel, "r");
  } else if (e.key === "F2") {
    e.preventDefault();
    startEdit(el[sel].querySelector("[data-f=t]"));
  } else if (e.key === "Escape") {
    sel = null;
    render();
  } else if (e.key.startsWith("Arrow")) {
    e.preventDefault();
    const n = N(sel),
      s = e.shiftKey ? 40 : 10;
    snapshot();
    if (e.key === "ArrowUp") n.y -= s;
    if (e.key === "ArrowDown") n.y += s;
    if (e.key === "ArrowLeft") n.x -= s;
    if (e.key === "ArrowRight") n.x += s;
    changed();
    render();
  }
});
document.addEventListener("paste", (e) => {
  const it = [...(e.clipboardData.items || [])].find((x) => x.type.startsWith("image/"));
  if (it && !editing) {
    e.preventDefault();
    const [x, y] = toWorld(innerWidth / 2, innerHeight / 2);
    addImg(sel, it.getAsFile(), [x, y]);
    return;
  }
  if (editing) {
    e.preventDefault();
    const tx = e.clipboardData.getData("text/plain") || "";
    if (editing.dataset.f === "d") {
      tx.split(/\r?\n/).forEach((l, i) => {
        if (i) document.execCommand("insertLineBreak");
        if (l) document.execCommand("insertText", false, l);
      });
    } else document.execCommand("insertText", false, tx);
  }
});
function doUndo() {
  stopEdit();
  if (!undo.length) return;
  redo.push(JSON.stringify(D));
  D = JSON.parse(undo.pop());
  applyProjectColors();
  if (sel && !N(sel)) sel = null;
  selE = null;
  changed();
  render();
}
function doRedo() {
  stopEdit();
  if (!redo.length) return;
  undo.push(JSON.stringify(D));
  D = JSON.parse(redo.pop());
  applyProjectColors();
  if (sel && !N(sel)) sel = null;
  selE = null;
  changed();
  render();
}
$("undo").onclick = doUndo;
$("redo").onclick = doRedo;
document.querySelectorAll("[data-lay]").forEach(
  (b) =>
    (b.onclick = () => {
      snapshot();
      D.dir = b.dataset.lay;
      layout(D.dir);
      changed();
      render();
      fit();
      toast(
        D.dir === "h" ? "Organizado da esquerda para a direita" : "Organizado de cima para baixo",
      );
    }),
);
$("add").onclick = () => {
  const [x, y] = toWorld(innerWidth / 2, innerHeight / 2);
  addNode(x - 140, y - 40);
};
$("zi").onclick = () => zoomAt(v.k * 1.2, innerWidth / 2, innerHeight / 2);
$("zo").onclick = () => zoomAt(v.k / 1.2, innerWidth / 2, innerHeight / 2);
$("zv").onclick = () => zoomAt(1, innerWidth / 2, innerHeight / 2);
$("fit").onclick = () => fit();
const toast = (m, ic) => {
  const t = $("toast");
  t.innerHTML = (ic || "") + "<span></span>";
  t.querySelector("span").textContent = m;
  t.classList.add("on");
  clearTimeout(toast.h);
  toast.h = setTimeout(() => t.classList.remove("on"), 2200);
};
$("save").onclick = () => {
  stopEdit();
  if (saving || changes === confirmed) return;
  saving = true;
  syncBtns();
  $("state").textContent = "Salvando…";
  notify({ type: "save", changes, roadmap: D });
};
addEventListener("message", ({ source, origin, data }) => {
  if (source !== parent || origin !== config.parentOrigin || data?.channel !== config.channel)
    return;
  if (data.type === "set-colors") {
    const { background, accent } = data.colors ?? {};
    if (![background, accent].every((c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c)))
      return;
    const current = D.colors ?? config.defaultColors;
    if (
      current.background.toLowerCase() === background.toLowerCase() &&
      current.accent.toLowerCase() === accent.toLowerCase()
    )
      return;
    stopEdit();
    snapshot();
    D.colors = { background: background.toLowerCase(), accent: accent.toLowerCase() };
    applyProjectColors();
    changed();
    wires();
    return;
  }
  if (!["result", "pdf-result"].includes(data.type)) return;
  if (data.type === "pdf-result") {
    $("pdf").disabled = false;
    toast(data.ok ? "PDF pronto" : "Não foi possível gerar o PDF. Tente novamente.");
    return;
  }
  saving = false;
  if (data.ok) {
    confirmed = data.changes;
    if (confirmed === changes) notify({ type: "clean" });
    $("state").textContent = confirmed === changes ? "Salvo" : "Alterações não salvas";
  } else {
    $("state").textContent = "Alterações não salvas";
    toast(data.message);
  }
  syncBtns();
});
$("pdf").onclick = () => {
  stopEdit();
  $("pdf").disabled = true;
  toast("Gerando PDF…");
  notify({ type: "pdf", roadmap: D });
};

addEventListener("resize", () => {
  if (!innerWidth || !innerHeight) return;
  if (!viewportWidth) return fit(true);
  v.x += (innerWidth - viewportWidth) / 2;
  v.y += (innerHeight - viewportHeight) / 2;
  viewportWidth = innerWidth;
  viewportHeight = innerHeight;
  apply();
});
window.addEventListener("focus", () => notify({ type: "canvas-focus" }));
applyProjectColors();
syncBtns();
render();
CARDS.addEventListener(
  "load",
  () => {
    wires();
    toolbar();
    handles();
  },
  true,
);
const settle = () =>
  Promise.all([
    document.fonts ? document.fonts.ready : 0,
    ...[...CARDS.querySelectorAll("img")].map((i) => (i.decode ? i.decode().catch(() => {}) : 0)),
  ]);
fit(true);
settle().then(() => {
  wires();
  fit(true);
});
