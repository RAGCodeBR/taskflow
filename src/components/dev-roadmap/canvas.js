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
const uid = () => crypto.randomUUID();
const config = JSON.parse(document.getElementById("config").textContent);
let D = config.roadmap;
if (D.logo) {
  $("project-logo").src = D.logo;
  $("project-logo").hidden = false;
}
let team = [],
  receipts = new Map(),
  currentUser = null,
  mentionTarget = null;
let pendingFocus = null;
let sel = null,
  selE = null,
  editing = null,
  draftCheck = null,
  undo = [],
  redo = [],
  changes = 0,
  confirmed = 0,
  saving = false,
  pendingImageBatches = 0;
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
let savedNodes = new Set(D.nodes.map((n) => n.id));
let savingNodes;
let openAfterSave = null;
let fileCounts = {};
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
  if (!editing || !editing.contains(event.target)) return;
  changed();
  if (event.isComposing || event.data !== "@" || !$("delegate").showModal) return;
  const field = editing.dataset.f;
  const range = getSelection()?.rangeCount && getSelection().getRangeAt(0).cloneRange();
  if (!range || !range.collapsed || range.startContainer.nodeType !== Node.TEXT_NODE) return;
  const prefix = range.startContainer.textContent.slice(0, range.startOffset);
  if (!/(^|\s)@$/.test(prefix)) return;
  const card = editing.closest(".n");
  if (!card || !field || !(["t", "d"].includes(field) || field.startsWith("ck."))) return;
  const node = N(card.dataset.id);
  const item = field.startsWith("ck.") ? checklistRows(node)[Number(field.slice(3))] : node;
  if (item) {
    range.setStart(range.startContainer, range.startOffset - 1);
    openMention(node, item, range);
  }
});
function syncBtns() {
  $("undo").disabled = !undo.length;
  $("redo").disabled = !redo.length;
  $("save").hidden = false;
  $("save").disabled = saving || pendingImageBatches > 0 || confirmed === changes;
  if (pendingImageBatches) $("state").textContent = "Preparando prints…";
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

function peopleHTML(node, target) {
  if (!target.assignees?.length) return "";
  const people = target.assignees.map((id) => {
    const name = team.find((person) => person.user_id === id)?.display_name ?? "Membro";
    const row = receipts.get([node.id, target === node ? "" : target.id, id].join("/"));
    const confirm =
      row && id === currentUser && !row.confirmed_at
        ? ` <button class="confirm-mention" data-confirm="${esc(row.id)}">Confirmar</button>`
        : "";
    return `<span>@${esc(name)}${row?.confirmed_at ? " ✓ confirmado" : ""}${confirm}</span>`;
  });
  return `<div class="assigned-people">${people.join(" · ")}</div>`;
}

const committedPrintTokens = new Set();
function inlineImageHTML(src, index) {
  if (src.startsWith("pending:")) {
    return `<span data-inline-pending="${esc(src)}" contenteditable="false">Preparando print…</span>`;
  }
  return `<img class="inline-print" data-inline-index="${index}" src="${esc(src)}" alt="Print no texto" draggable="false" contenteditable="false">`;
}
function inlineTextHTML(text, prints) {
  if (!prints?.length) return esc(text);
  let start = 0;
  let html = "";
  for (const [index, print] of prints.entries()) {
    html += esc(text.slice(start, print.at)) + inlineImageHTML(print.src, index);
    start = print.at;
  }
  return html + esc(text.slice(start));
}
// innerText conserva as quebras criadas pelo navegador. As marcas temporárias medem
// a posição das imagens no mesmo texto que será salvo, inclusive com emojis.
function readInlineField(field) {
  const separator = crypto.randomUUID();
  const sources = Array.from(
    field.querySelectorAll("img.inline-print, [data-inline-pending]"),
    (el) => {
      const src = el.dataset.inlinePending ?? el.getAttribute("src");
      if (el.dataset.inlinePending) committedPrintTokens.add(src);
      el.replaceWith(document.createTextNode(separator));
      return src;
    },
  );
  const parts = field.innerText.replace(/\u00a0/g, " ").split(separator);
  const prints = [];
  let text = parts[0];
  for (const [i, src] of sources.entries()) {
    prints.push({ at: text.length, src });
    text += parts[i + 1] ?? "";
  }
  return { text, prints };
}

function cardHTML(n, num) {
  const tx = `<span class="tx" data-f="t" data-ph="Título">${inlineTextHTML(n.t, n.type === "lock" ? undefined : n.titlePrints)}</span>`;
  let h = "";
  if (n.type === "lock") {
    const has = !!(
      n.d ||
      n.inlinePrints?.length ||
      (n.items || []).length ||
      (n.checks || []).length ||
      (n.imgs || []).length ||
      n.legend
    );
    h = `<h3><span class="pad">${IC.lock}</span>${tx}</h3><div class="lk-note">${has ? "Conteúdo bloqueado" : "Conteúdo ainda não liberado"}</div><div class="ghost"><i style="width:88%"></i><i style="width:64%"></i>${has ? '<i style="width:76%"></i>' : ""}</div>`;
  } else h = `<h3>${n.type === "tela" ? `<span class="num">${num || ""}</span>` : ""}${tx}</h3>`;
  if (n.type !== "lock") {
    h += `<div class="d" data-f="d" data-ph="Descrição">${inlineTextHTML(n.d || "", n.inlinePrints)}</div>`;
    if (n.legend)
      h += `<div class="leg">${n.legend.map((l, i) => `<div><button class="dotc" data-dot="${i}" style="background:${esc(l.c)}" aria-label="Trocar cor"></button><span class="lt" data-f="leg.${i}" data-ph="Situação">${esc(l.t)}</span></div>`).join("")}</div><button class="legadd" data-legadd>+ cor</button>`;
    else
      h += `<div class="its" data-f="items" data-ph="Itens, um por linha">${(n.items || []).map((t) => `<div>${esc(t)}</div>`).join("")}</div>`;
    const rows = checklistRows(n);
    if (rows.length) {
      const total = n.checks?.length ?? 0;
      const done = rows.filter((item) => item.done).length;
      const pc = total ? Math.round((done / total) * 100) : 0;
      h += `<div class="chk"><div class="ck-head"><span>Checklist</span><b>${done}/${total}</b></div><div class="ck-bar"><i style="width:${pc}%"></i></div>${rows.map((c, i) => `<div class="ck${c.done ? " done" : ""}${pendingFocus?.nodeId === n.id && c.id && pendingFocus.checkId === c.id ? " focus-target" : ""}"><button class="box" data-ck="${i}" role="checkbox" aria-checked="${!!c.done}" aria-label="Marcar tarefa">${IC.ok}</button><div class="check-body"><span class="ckt" data-f="ck.${i}" data-ph="Tarefa">${inlineTextHTML(c.t, c.inlinePrints)}</span>${peopleHTML(n, c)}</div><button class="mention-item" data-assign="${i}" aria-label="Mencionar no item">@</button><button class="ckx" data-ckx="${i}" aria-label="Remover tarefa">${IC.x}</button></div>`).join("")}<button class="legadd" data-ckadd>+ tarefa</button></div>`;
    }
    if (n.imgs && n.imgs.length)
      h += `<div class="shots">${n.imgs.map((src, i) => `<img src="${esc(src)}" data-zoom="${i}" alt="Imagem do cartão" draggable="false">`).join("")}</div>`;
    if (n.type === "root" && n.chip) h += `<span class="chip" data-f="chip">${esc(n.chip)}</span>`;
  }
  if (n.completed) h = '<div class="completion-label">✓ Concluído</div>' + h;
  h += peopleHTML(n, n);
  h += `<div class="card-actions"><button data-complete aria-pressed="${!!n.completed}">${n.completed ? "Reabrir" : "Concluir cartão"}</button><button data-background>Cor de fundo</button>${n.type !== "lock" ? '<button data-print title="Selecione imagens, cole um print ou arraste-o para o cartão">Adicionar print</button>' : ""}<button data-panel="files">${savedNodes.has(n.id) ? "Arquivos" : "Salvar e anexar arquivos"}${fileCounts[n.id] ? " (" + fileCounts[n.id] + ")" : ""}</button><button data-panel="tasks">${savedNodes.has(n.id) ? "Delegar tarefa" : "Salvar e delegar tarefa"}</button><button data-assign="card">@ Mencionar</button><button data-access>Login e senha</button>${n.type !== "lock" && (n.items?.length || !n.checks?.length) ? "<button data-convert>Converter em checklist</button>" : ""}</div>`;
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
    d.className =
      "n t-" + n.type + (n.completed ? " card-complete" : "") + (sel === n.id ? " sel" : "");
    if (d.dataset.background !== n.background) {
      if (n.background) {
        d.dataset.background = n.background;
        d.style.setProperty("--node-background", n.background);
        const [r, g, b] = n.background
          .slice(1)
          .match(/../g)
          .map((hex) => {
            const c = parseInt(hex, 16) / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          });
        d.style.setProperty(
          "--node-ink",
          0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000" : "#fff",
        );
      } else {
        delete d.dataset.background;
        d.style.removeProperty("--node-background");
        d.style.removeProperty("--node-ink");
      }
    }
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
  if (focusRoot && k < 0.75 && config.localDraft && innerWidth >= 768) {
    // Mostra as duas colunas a partir da primeira etapa, mantendo o texto legível.
    v.k = Math.min(1, (innerWidth - pad * 2) / (c - a));
    v.x = (innerWidth - (c - a) * v.k) / 2 - a * v.k;
    v.y = top + 10 - b * v.k;
    return apply();
  }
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
function createCard(x, y, title) {
  const n = {
    id: uid(),
    type: "card",
    t: title,
    d: "",
    items: [],
    x: Math.round(x),
    y: Math.round(y),
  };
  if (D.defaultCardBackground) n.background = D.defaultCardBackground;
  D.nodes.push(n);
  return n;
}
function addNode(x, y, from, side, k) {
  stopEdit();
  snapshot();
  const n = createCard(x, y, "");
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
  const card = f.closest(".n");
  const node = card && N(card.dataset.id);
  if (f.dataset.f === "t" && node?.type === "lock" && node.titlePrints?.length) return shake(card);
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
  if (k === "d" || (k === "t" && n.type !== "lock") || k.startsWith("ck.")) {
    const isCheck = k.startsWith("ck.");
    const printKey = k === "t" ? "titlePrints" : "inlinePrints";
    const index = Number(k.slice(3));
    const isDraft = isCheck && draftCheck?.cardId === n.id && index === (n.checks?.length ?? 0);
    const target = !isCheck ? n : isDraft ? draftCheck.item : n.checks?.[index];
    if (isDraft) draftCheck = null;
    if (!target) return render();
    const prop = k === "d" ? "d" : "t";
    const value = readInlineField(f);
    const text = value.prints.length
      ? value.text
      : k === "d"
        ? value.text.replace(/[ \t]+\n/g, "\n").replace(/^\n+|\s+$/g, "")
        : value.text.replace(/\s+/g, " ").trim();
    const empty = !text && !value.prints.length;
    if (isDraft && empty) return render();
    if (
      isDraft ||
      (target[prop] ?? "") !== text ||
      JSON.stringify(target[printKey] ?? []) !== JSON.stringify(value.prints) ||
      (isCheck && empty)
    ) {
      snapshot();
      target[prop] = text;
      if (value.prints.length) target[printKey] = value.prints;
      else delete target[printKey];
      if (isDraft) (n.checks ??= []).push(target);
      else if (isCheck && empty) n.checks.splice(index, 1);
      changed();
    }
    render();
    return;
  }
  const val =
    k === "items"
      ? f.innerText
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean)
      : f.innerText.replace(/\s+/g, " ").trim();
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
  if (
    e.target.closest(
      "[data-ck], [data-ckx], [data-ckadd], [data-assign], [data-complete], [data-background], [data-panel], [data-print], [data-access], [data-convert], [data-confirm]",
    )
  )
    return;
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
    const z = e.target.closest("[data-zoom],[data-inline-index]");
    drag = {
      wasSel,
      fieldKey: field?.dataset.f,
      t: "card",
      id,
      sx: e.clientX,
      sy: e.clientY,
      ox: n.x,
      oy: n.y,
      m: false,
      snap: JSON.stringify(D),
      zoom: z ? Number(z.dataset.zoom ?? z.dataset.inlineIndex) : undefined,
      inlineField: z?.hasAttribute("data-inline-index")
        ? z.closest("[data-f]")?.dataset.f
        : undefined,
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
    } else if (d.zoom !== undefined) openLB(d.id, d.zoom, d.inlineField);
    else if (e.type === "pointerup") {
      const f = d.fieldKey && el[d.id].querySelector(`[data-f="${CSS.escape(d.fieldKey)}"]`);
      if (f && (N(d.id).type !== "lock" || f.dataset.f === "t")) startEdit(f, e.clientX, e.clientY);
      else if (d.wasSel && N(d.id).type === "lock") shake(el[d.id]);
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
  if (
    editing ||
    e.target.closest(
      "[data-ck], [data-ckx], [data-ckadd], [data-assign], [data-complete], [data-background], [data-panel], [data-print], [data-access], [data-convert], [data-confirm]",
    )
  )
    return;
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
  const action = e.target.closest(
    "[data-assign],[data-complete],[data-background],[data-panel],[data-print],[data-access],[data-convert],[data-confirm]",
  );
  if (action) {
    const n = N(action.closest(".n").dataset.id);
    const target =
      action.dataset.assign === undefined || action.dataset.assign === "card"
        ? n
        : checklistRows(n)[Number(action.dataset.assign)];
    stopEdit();
    if (action.dataset.panel) {
      const request = {
        type: "open-card-panel",
        panel: action.dataset.panel,
        nodeId: n.id,
        title: n.t,
      };
      if (savedNodes.has(n.id)) return notify(request);
      if (saving || pendingImageBatches)
        return toast("Aguarde o salvamento ou o preparo dos prints.");
      openAfterSave = request;
      $("save").click();
      return;
    }
    if (action.hasAttribute("data-print")) {
      selectPrints(n.id);
    } else if (action.hasAttribute("data-background")) {
      openCardBackground(n);
    } else if (action.hasAttribute("data-access")) {
      if (!savedNodes.has(n.id))
        return toast("Salve o novo cartão para cadastrar o login e a senha.");
      notify({ type: "open-access", nodeId: n.id });
    } else if (action.hasAttribute("data-confirm")) {
      notify({ type: "ack", id: action.dataset.confirm });
    } else if (action.hasAttribute("data-assign")) {
      if (target !== n && !n.checks?.includes(target))
        return toast("Escreva o item antes de mencionar alguém.");
      openMention(n, target);
    } else {
      snapshot();
      if (action.hasAttribute("data-complete")) n.completed = !n.completed;
      else {
        const lines = n.items?.length ? n.items : n.t?.trim() ? [n.t] : [];
        (n.checks ??= []).push(...lines.map((t) => ({ id: crypto.randomUUID(), t, done: false })));
        n.items = [];
        if (!lines.length) addCheck(n.id);
      }
      changed();
      render();
    }
    return;
  }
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
async function readImg(file) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 1920 / image.naturalWidth, 4096 / image.naturalHeight);
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    // Mantém o texto dos prints nítido quando o PNG cabe confortavelmente no mapa.
    if (file.type === "image/png") {
      const png = canvas.toDataURL("image/png");
      if (png.startsWith("data:image/png;") && png.length <= 512 * 1024) return png;
    }
    const jpeg = canvas.toDataURL("image/jpeg", 0.88);
    return jpeg.startsWith("data:image/jpeg;") && jpeg.length <= 8_000_000 ? jpeg : null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
function markInlinePaste(field) {
  const token = "pending:" + crypto.randomUUID();
  const selection = getSelection();
  const range = selection.rangeCount ? selection.getRangeAt(0) : document.createRange();
  if (!selection.rangeCount || !field.contains(range.commonAncestorContainer)) {
    range.selectNodeContents(field);
    range.collapse(false);
  }
  let replaced = { text: "", prints: [] };
  if (!range.collapsed) {
    const copy = document.createElement("div");
    copy.append(range.cloneContents());
    if (copy.querySelector("[data-inline-pending]")) return null;
    copy.style.cssText = "position:fixed;left:-100000px;white-space:pre-wrap";
    document.body.append(copy);
    replaced = readInlineField(copy);
    copy.remove();
  }
  range.deleteContents();
  const marker = range.createContextualFragment(inlineImageHTML(token, 0)).firstChild;
  range.insertNode(marker);
  range.setStartAfter(marker);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  return { token, replaced };
}
function finishInlinePaste({ token, replaced }, sources) {
  const content = sources.length
    ? { text: "", prints: sources.map((src) => ({ at: 0, src })) }
    : replaced;
  // Se o usuário saiu do campo durante a leitura da imagem, a marca pode estar
  // no modelo ou no histórico. Resolva a mesma posição também nessas cópias.
  function resolveField(field, textKey, printKey) {
    const prints = field[printKey];
    const index = prints?.findIndex((p) => p.src === token) ?? -1;
    if (index < 0) return;
    const at = prints[index].at;
    const text = field[textKey] ?? "";
    field[textKey] = text.slice(0, at) + content.text + text.slice(at);
    const replacement = [...content.prints.map((p) => ({ at: at + p.at, src: p.src }))];
    for (let j = index + 1; j < prints.length; j++) prints[j].at += content.text.length;
    prints.splice(index, 1, ...replacement);
    if (!field[printKey].length) delete field[printKey];
  }
  function resolveInMap(map) {
    for (const node of map.nodes) {
      resolveField(node, "t", "titlePrints");
      resolveField(node, "d", "inlinePrints");
      for (const item of node.checks ?? []) resolveField(item, "t", "inlinePrints");
    }
    return map;
  }
  const resolveSnapshot = (snap) =>
    snap.includes(token) ? JSON.stringify(resolveInMap(JSON.parse(snap))) : snap;
  if (committedPrintTokens.delete(token)) {
    resolveInMap(D);
    undo = undo.map(resolveSnapshot);
    redo = redo.map(resolveSnapshot);
    if (drag?.snap) drag.snap = resolveSnapshot(drag.snap);
  }
  const marker = editing?.querySelector(`[data-inline-pending="${token}"]`);
  if (marker) {
    const sel = getSelection();
    const atCaret =
      sel.isCollapsed &&
      sel.anchorNode === marker.parentNode &&
      sel.anchorNode.childNodes[sel.anchorOffset - 1] === marker;
    const range = document.createRange();
    range.selectNode(marker);
    const fragment = range.createContextualFragment(inlineTextHTML(content.text, content.prints));
    const last = fragment.lastChild;
    marker.replaceWith(fragment);
    if (last && atCaret) {
      range.setStartAfter(last);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  }
  render();
}
async function addPrints(id, files, at, inlineField) {
  if (!files.length) return;
  if (files.some((file) => !file.type.startsWith("image/")))
    return toast("Selecione apenas arquivos de imagem.");
  if (id && N(id)?.type === "lock") return shake(el[id]);
  const bookmark = inlineField ? markInlinePaste(inlineField) : null;
  if (inlineField && !bookmark) return toast("Aguarde o print selecionado terminar de carregar.");
  if (bookmark) changed();
  else stopEdit();
  let inlineSources = [];
  pendingImageBatches++;
  notify({ type: "dirty" });
  syncBtns();
  try {
    // O banco limita o documento JSON a 16 MiB. Um lote só entra inteiro.
    const maxBytes = 16 * 1024 * 1024;
    const sources = [];
    let bytes = 0;
    for (const file of files) {
      const src = await readImg(file);
      if (!src) return toast("O print é muito grande. Recorte a imagem e tente novamente.");
      bytes += src.length + 3;
      if (bytes > maxBytes) break;
      sources.push(src);
    }
    if (bytes + new Blob([JSON.stringify(D)]).size > maxBytes) {
      return toast(
        "Os prints excedem o limite de 16 MB do roadmap. Reduza as imagens e tente novamente.",
      );
    }
    if (id && !N(id)) return toast("O cartão foi removido antes de incluir os prints.");
    if (id && N(id).type === "lock") return toast("Libere o cartão antes de adicionar prints.");
    if (bookmark) {
      inlineSources = sources;
      return;
    }
    snapshot();
    const node = id ? N(id) : createCard(at[0] - 140, at[1] - 40, "Print");
    (node.imgs ??= []).push(...sources);
    if (!id && !sel && !editing) sel = node.id;
    changed();
    render();
    toast(sources.length === 1 ? "Print adicionado" : "Prints adicionados", IC.ok);
  } catch {
    toast("Não foi possível abrir a imagem. Tente um arquivo PNG, JPG ou WebP.");
  } finally {
    if (bookmark) finishInlinePaste(bookmark, inlineSources);
    pendingImageBatches--;
    if (!pendingImageBatches) {
      if (!saving && confirmed === changes) notify({ type: "clean" });
      $("state").textContent = saving
        ? "Salvando…"
        : confirmed === changes
          ? confirmed
            ? "Salvo"
            : ""
          : "Alterações não salvas";
    }
    syncBtns();
  }
}
function selectPrints(id) {
  $("file").dataset.for = id;
  $("file").click();
}
$("file").addEventListener("change", (event) => {
  const files = Array.from(event.target.files);
  void addPrints(event.target.dataset.for, files);
  event.target.value = "";
});
let lbAt = null;
function openLB(id, i, fieldKey) {
  const n = N(id);
  if (!n) return;
  const field = fieldKey?.startsWith("ck.") ? n.checks?.[Number(fieldKey.slice(3))] : n;
  const collection = fieldKey === "t" ? n.titlePrints : fieldKey ? field?.inlinePrints : n.imgs;
  const src = fieldKey ? collection?.[i]?.src : collection?.[i];
  if (!src) return;
  lbAt = { collection, i };
  $("lbimg").src = src;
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
  snapshot();
  lbAt.collection.splice(lbAt.i, 1);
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
  const files = Array.from(e.dataTransfer.files);
  if (!files.length) return;
  const c = e.target.closest && e.target.closest(".n");
  void addPrints(c?.dataset.id, files, toWorld(e.clientX, e.clientY));
});
const backgroundDialog = $("card-background-dialog");
const backgroundPicker = $("card-background-picker");
const useForNewCards = $("card-background-default");
function chooseCardBackground(color) {
  backgroundDialog.dataset.color = color;
  if (color) backgroundPicker.value = color;
  $("card-background-value").textContent = color || "Padrão do tipo";
  backgroundDialog.querySelectorAll("[data-swatch]").forEach((b) => {
    b.setAttribute("aria-pressed", String(b.dataset.swatch === color));
  });
}
function openCardBackground(node) {
  backgroundDialog.dataset.node = node.id;
  backgroundPicker.value = node.background ?? "#ffffff";
  useForNewCards.checked = false;
  $("card-background-complete").hidden = !node.completed;
  chooseCardBackground(node.background ?? "");
  backgroundDialog.showModal();
}
backgroundPicker.oninput = () => chooseCardBackground(backgroundPicker.value);
backgroundDialog.addEventListener("click", (event) => {
  const swatch = event.target.closest("[data-swatch]");
  if (swatch) chooseCardBackground(swatch.dataset.swatch);
});
$("card-background-cancel").onclick = () => backgroundDialog.close();
$("card-background-apply").onclick = () => {
  const node = N(backgroundDialog.dataset.node);
  const color = backgroundDialog.dataset.color || undefined;
  if (
    node &&
    (node.background !== color || (useForNewCards.checked && D.defaultCardBackground !== color))
  ) {
    snapshot();
    if (color) node.background = color;
    else delete node.background;
    if (useForNewCards.checked) {
      if (color) D.defaultCardBackground = color;
      else delete D.defaultCardBackground;
    }
    changed();
    render();
  }
  backgroundDialog.close();
  el[sel]?.querySelector("[data-background]")?.focus();
};

function renderMentionOptions() {
  const { target } = mentionTarget;
  const normalize = (value) =>
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  const search = normalize($("delegate-search").value.replace(/^@/, "").trim());
  const people = team.filter((person) => normalize(person.display_name).includes(search));
  $("delegate-people").innerHTML =
    people
      .map((person) => {
        const selected = !!target.assignees?.includes(person.user_id);
        return `<button type="button" data-person="${esc(person.user_id)}" aria-pressed="${selected}">${selected ? "✓ " : ""}${esc(person.display_name)}</button>`;
      })
      .join("") || "Nenhuma pessoa encontrada.";
}
function openMention(node, target, range) {
  if (!team.length) return toast("A lista da equipe ainda não está disponível.");
  mentionTarget = { node, target, range };
  $("delegate-search").value = "";
  renderMentionOptions();
  $("delegate").showModal();
  $("delegate-search").focus();
}
$("delegate-search").oninput = renderMentionOptions;
$("delegate-close").onclick = () => $("delegate").close();
$("delegate").onclose = () => {
  mentionTarget = null;
};
$("delegate-people").onclick = (event) => {
  const person = team.find((p) => p.user_id === event.target.closest("button")?.dataset.person);
  if (!person || !mentionTarget) return;
  const { node, target, range } = mentionTarget;
  const selected = (target.assignees ?? []).includes(person.user_id);
  snapshot();
  if (node !== target && !target.id) target.id = crypto.randomUUID();
  if (range || !selected)
    target.assignees = [...new Set([...(target.assignees ?? []), person.user_id])];
  else target.assignees = target.assignees.filter((id) => id !== person.user_id);
  changed();
  if (range && editing) {
    $("delegate").close();
    editing.focus();
    range.deleteContents();
    const name = document.createTextNode("@" + person.display_name + " ");
    range.insertNode(name);
    range.setStartAfter(name);
    range.collapse(true);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  } else {
    render();
    renderMentionOptions();
  }
};
function focusMention() {
  const data = pendingFocus;
  const n = N(data.nodeId);
  if (!n) return toast("Este cartão foi removido do projeto.");
  if (!viewportWidth) return;
  sel = n.id;
  selE = null;
  render();
  const b = box(n.id);
  v.k = Math.min(1, (innerWidth - 24) / b.w);
  v.x = innerWidth / 2 - (b.x + b.w / 2) * v.k;
  v.y = Math.max(100, innerHeight / 2 - (b.h * v.k) / 2) - b.y * v.k;
  apply();
  const index = data.checkId && n.checks?.findIndex((c) => c.id === data.checkId);
  document.querySelector(".focus-target")?.classList.remove("focus-target");
  if (data.checkId && index >= 0) {
    const row = el[n.id].querySelector(`[data-f="ck.${index}"]`)?.closest(".ck");
    if (row) {
      row.classList.add("focus-target");
      const r = row.getBoundingClientRect();
      v.y += innerHeight / 2 - (r.top + r.height / 2);
      apply();
    }
  }
  if (data.mention) {
    notify({ type: "read-mention", id: data.mention });
    data.mention = null;
  }
}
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
    selectPrints(n.id);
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
  if (backgroundDialog.open) return;
  if ($("delegate").open) {
    if (e.key === "Enter" && e.target === $("delegate-search")) {
      e.preventDefault();
      $("delegate-people").querySelector("button")?.click();
    }
    return;
  }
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
      const hasText = editing.textContent.trim() || editing.querySelector(".inline-print");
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
  if (!e.clipboardData || document.querySelector("dialog[open]") || !$("lb").hidden) return;
  const data = e.clipboardData;
  let files = Array.from(data.files).filter((file) => file.type.startsWith("image/"));
  if (!files.length) {
    files = Array.from(data.items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter(Boolean);
  }
  if (files.length) {
    e.preventDefault();
    const id = editing?.closest(".n")?.dataset.id ?? sel;
    const key = editing?.dataset.f;
    const inlineField = key === "d" || key === "t" || key?.startsWith("ck.") ? editing : null;
    void addPrints(id, files, toWorld(innerWidth / 2, innerHeight / 2), inlineField);
    return;
  }
  if (editing) {
    e.preventDefault();
    const tx = data.getData("text/plain");
    if (!tx)
      return toast("O navegador não recebeu texto nem imagem. Copie o print e tente novamente.");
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
  if (saving || pendingImageBatches || changes === confirmed) return;
  saving = true;
  savingNodes = new Set(D.nodes.map((n) => n.id));
  syncBtns();
  $("state").textContent = "Salvando…";
  notify({ type: "save", changes, roadmap: D });
};
addEventListener("message", ({ source, origin, data }) => {
  if (source !== parent || origin !== config.parentOrigin || data?.channel !== config.channel)
    return;
  if (data.type === "file-counts") {
    fileCounts = data.counts;
    render();
    return;
  }
  if (data.type === "team") {
    team = data.team ?? [];
    receipts = new Map(
      (data.assignments ?? []).map((a) => [[a.node_id, a.check_id, a.user_id].join("/"), a]),
    );
    currentUser = data.userId;
    render();
    return;
  }
  if (data.type === "ack-result") return toast(data.message);
  if (data.type === "focus-card") {
    pendingFocus = data;
    focusMention();
    return;
  }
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
    savedNodes = savingNodes ?? savedNodes;
    if (openAfterSave && N(openAfterSave.nodeId)) notify(openAfterSave);
    render();
    confirmed = data.changes;
    if (confirmed === changes && !pendingImageBatches) notify({ type: "clean" });
    $("state").textContent = confirmed === changes ? "Salvo" : "Alterações não salvas";
  } else {
    $("state").textContent = "Alterações não salvas";
    toast(data.message);
  }
  openAfterSave = null;
  syncBtns();
});
$("pdf").onclick = () => {
  if (pendingImageBatches) return toast("Aguarde o preparo dos prints para gerar o PDF.");
  stopEdit();
  $("pdf").disabled = true;
  toast("Gerando PDF…");
  notify({ type: "pdf", roadmap: D });
};

addEventListener("resize", () => {
  if (!innerWidth || !innerHeight) return;
  if (!viewportWidth) {
    fit(true);
    if (pendingFocus) focusMention();
    return;
  }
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
  if (pendingFocus) focusMention();
});
