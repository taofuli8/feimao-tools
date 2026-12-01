import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { hideComfyWidget, useDomLayout } from "./hide_widget.js";

// Ming-Image 官方 Figma-style JSON 画框编辑器。
// 字段与官方 JSON 一一对应，不在背后翻译、不自动编造内容：
//   canvas_settings: aspect_ratio / ambient_lighting / image_style
//   layers[]:        description / coordinates / hierarchy_and_relation / color_specs
// 拖拽画框只改写 coordinates（它本身就是坐标字段），其余字段原样保留。

const NODE_CLASS = "feimao_tools_Ming_Box";
const MIN_BOX = 12;
const HANDLE = 9;
const STYLE_ID = "tmp-ming-style";
const FIELDS = ["aspect_ratio", "ambient_lighting", "image_style", "layers", "宽度", "高度", "粘贴提示词"];

const ASPECTS = [
  ["1:1", "1:1"],
  ["2:3", "2:3"],
  ["3:2", "3:2"],
  ["3:4", "3:4"],
  ["4:3", "4:3"],
  ["9:16", "9:16"],
  ["16:9", "16:9"],
  ["21:9", "21:9"],
];
const RATIO_PARTS = {
  "1:1": [1, 1], "2:3": [2, 3], "3:2": [3, 2], "3:4": [3, 4],
  "4:3": [4, 3], "9:16": [9, 16], "16:9": [16, 9], "21:9": [21, 9],
};

function clamp(value, lo, hi) { return Math.min(hi, Math.max(lo, value)); }
function round9(value) { return Math.round(Number(value) * 1e9) / 1e9; }
function gcd(a, b) { return b ? gcd(b, a % b) : a; }

function calcSize(ratio, megapixels) {
  const parts = RATIO_PARTS[ratio] || [16, 9];
  const mp = Number(megapixels) || 1;
  const unit = Math.sqrt((mp * 1e6) / (parts[0] * parts[1]));
  return [Math.max(16, Math.round((parts[0] * unit) / 16) * 16), Math.max(16, Math.round((parts[1] * unit) / 16) * 16)];
}

function snapSize(value) {
  const n = Math.round(Number(value) || 16);
  return clamp(Math.round(n / 16) * 16, 16, 16384);
}

function ratioFromSize(width, height) {
  const w = Math.max(1, Number(width) || 1);
  const h = Math.max(1, Number(height) || 1);
  const d = gcd(Math.round(w), Math.round(h)) || 1;
  return `${Math.round(w / d)}:${Math.round(h / d)}`;
}

// coordinates 字符串 <-> 画框内部 [y0,x0,y1,x1]（0-1000 归一化）
function bboxToCoordinates(bbox) {
  const [y0, x0, y1, x1] = bbox;
  const fixed = (v) => Number(v).toFixed(3);
  return `cx: ${fixed((x0 + x1) / 2000)}, cy: ${fixed((y0 + y1) / 2000)}, w: ${fixed((x1 - x0) / 1000)}, h: ${fixed((y1 - y0) / 1000)}`;
}

function coordinatesToBbox(text) {
  const m = /cx:\s*([\d.]+),\s*cy:\s*([\d.]+),\s*w:\s*([\d.]+),\s*h:\s*([\d.]+)/.exec(String(text || ""));
  if (!m) return null;
  const cx = Number(m[1]); const cy = Number(m[2]); const w = Number(m[3]); const h = Number(m[4]);
  if (![cx, cy, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return null;
  const bbox = [
    clamp(Math.round((cy - h / 2) * 1000), 0, 1000),
    clamp(Math.round((cx - w / 2) * 1000), 0, 1000),
    clamp(Math.round((cy + h / 2) * 1000), 0, 1000),
    clamp(Math.round((cx + w / 2) * 1000), 0, 1000),
  ];
  return bbox[2] > bbox[0] && bbox[3] > bbox[1] ? bbox : null;
}

function normalizeColors(value) {
  const colors = (Array.isArray(value) ? value : []).map((v) => String(v).trim().toUpperCase())
    .filter((v) => /^#?[0-9A-F]{6}$/.test(v))
    .map((v) => (v.startsWith("#") ? v : `#${v}`));
  return colors.slice(0, 8);
}

function parseLayers(raw) {
  let parsed;
  try { parsed = JSON.parse(String(raw || "[]")); } catch { return []; }
  const data = parsed && !Array.isArray(parsed) && Array.isArray(parsed.layers) ? parsed.layers : parsed;
  if (!Array.isArray(data)) return [];
  const layers = [];
  for (const layer of data) {
    if (!layer || typeof layer !== "object") continue;
    const bbox = coordinatesToBbox(layer.coordinates) || [200, 200, 520, 720];
    layers.push({
      description: String(layer.description || ""),
      coordinates: String(layer.coordinates || bboxToCoordinates(bbox)),
      hierarchy_and_relation: String(layer.hierarchy_and_relation || ""),
      color_specs: normalizeColors(layer.color_specs),
      bbox,
    });
  }
  return layers;
}

function serializeLayers(layers) {
  return JSON.stringify(layers.map((layer) => ({
    description: layer.description || "",
    coordinates: layer.coordinates || "",
    hierarchy_and_relation: layer.hierarchy_and_relation || "",
    color_specs: (layer.color_specs || []).slice(0, 8),
  })));
}

function extractJson(text) {
  const raw = String(text || "").trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const s = raw.indexOf("{"); const e = raw.lastIndexOf("}");
  if (s >= 0 && e > s) { try { return JSON.parse(raw.slice(s, e + 1)); } catch { /* noop */ } }
  return null;
}

function widget(node, name) {
  return (node.widgets || []).find((w) => w?.name === name) || null;
}
function graphLink(graph, id) {
  if (!graph) return null;
  if (typeof graph.getLink === "function") return graph.getLink(id);
  return (graph.links || []).find((l) => (Array.isArray(l) ? l[0] : l?.id) === id) || null;
}
function numberFromNode(node) {
  if (!node) return null;
  for (const name of ["value", "width", "height"]) {
    const value = Number(widget(node, name)?.value);
    if (Number.isFinite(value) && value > 0) return value;
  }
  return null;
}
function linkedNumber(node, name, fallback) {
  const input = (node.inputs || []).find((i) => i?.name === name);
  if (input?.link != null) {
    const link = graphLink(node.graph, input.link);
    const origin = link ? node.graph?.getNodeById?.(link.origin_id) : null;
    const value = numberFromNode(origin);
    if (value) return value;
  }
  const local = Number(widget(node, name)?.value);
  return Number.isFinite(local) && local > 0 ? local : fallback;
}
function downstream(node) {
  const out = [];
  const seen = new Set();
  const walk = (n) => {
    if (!n || seen.has(n.id)) return;
    seen.add(n.id);
    for (const outSlot of n.outputs || []) {
      for (const linkId of outSlot.links || []) {
        const link = graphLink(n.graph, linkId);
        const targetId = Array.isArray(link) ? link[3] : link?.target_id;
        const target = n.graph?.getNodeById?.(targetId);
        if (target && !seen.has(target.id)) { out.push(target); walk(target); }
      }
    }
  };
  walk(node);
  return out;
}
function isOutputNode(node) {
  const t = String(node?.type || "");
  return /SaveImage|PreviewImage|Save.*Image/i.test(t) && !/Ming_Box|Moss_Box/.test(t);
}
function rerollSeeds(nodes) {
  for (const node of nodes) {
    for (const w of node.widgets || []) {
      if (/seed/i.test(w?.name || "") && typeof w.value === "number") w.value = Math.floor(Math.random() * 1e9);
    }
  }
}
async function copyText(text) {
  try { await navigator.clipboard.writeText(String(text)); return true; } catch { return false; }
}
async function readClipboard() {
  try { return await navigator.clipboard.readText(); } catch { return null; }
}
function button(label, className) {
  const el = document.createElement("button");
  el.type = "button";
  el.textContent = label;
  el.className = className || "";
  return el;
}

function ensureStyle() {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    .tmp-ming { height:100%; min-height:0; box-sizing:border-box; display:flex; flex-direction:column; gap:6px; padding:6px;
      background:#1c1c20; color:#d8d8de; border-radius:8px; overflow:hidden; font:12px system-ui,sans-serif; }
    .tmp-ming-bar, .tmp-ming-size { display:flex; flex-wrap:wrap; gap:6px; align-items:center; flex:0 0 auto; }
    .tmp-ming-size input[type="number"] { width:74px; }
    .tmp-ming button { min-height:28px; padding:0 10px; color:#f4f4f5; background:#3b3e43; border:1px solid #565a60; border-radius:4px; cursor:pointer; }
    .tmp-ming button:hover:not(:disabled) { background:#494d53; }
    .tmp-ming button:disabled { opacity:.55; cursor:default; }
    .tmp-ming button.primary { background:#347257; border-color:#438e6c; }
    .tmp-ming button.on { background:#5a5e66; color:#fff; }
    .tmp-ming-stage { position:relative; flex:1 1 auto; min-height:190px; background:#141416; border-radius:6px; overflow:hidden; }
    .tmp-ming-stage canvas { position:absolute; inset:0; width:100%; height:100%; display:block; outline:none; cursor:crosshair; touch-action:none; }
    .tmp-ming-form { display:flex; flex-direction:column; gap:6px; flex:0 0 auto; }
    .tmp-ming-field { display:flex; flex-direction:column; gap:2px; color:#8b8b96; }
    .tmp-ming-field input, .tmp-ming-field textarea, .tmp-ming-paste {
      box-sizing:border-box; border:1px solid #3a3a42; border-radius:6px; background:#26262c; color:#d8d8de; padding:4px 6px; font:12px system-ui,sans-serif; outline:none; }
    .tmp-ming-field textarea { height:44px; resize:vertical; }
    .tmp-ming-label-en { color:#6f6f7a; font-size:10px; font-weight:400; }
    .tmp-ming-colors { display:flex; align-items:center; gap:6px; color:#8b8b96; flex-wrap:wrap; }
    .tmp-ming-colors select { height:28px; max-width:190px; box-sizing:border-box; border:1px solid #3a3a42;
      border-radius:6px; background:#26262c; color:#d8d8de; padding:0 6px; font:12px system-ui,sans-serif; outline:none; }
    .tmp-ming-colors select:disabled { opacity:.55; }
    .tmp-ming-swatch { width:22px; height:22px; border:1px solid #565a60; border-radius:4px; cursor:pointer; padding:0; }
    .tmp-ming-swatch.on { outline:2px solid #f2d06b; outline-offset:1px; }
    .tmp-ming-colors input[type="color"] { width:28px; height:28px; padding:0; border:1px solid #565a60; border-radius:4px; background:#26262c; cursor:pointer; }
    .tmp-ming-colors input[type="text"].hex { width:78px; height:28px; box-sizing:border-box; border:1px solid #3a3a42; border-radius:6px; background:#26262c; color:#d8d8de; padding:0 6px; }
    .tmp-ming-paste-label { display:flex; justify-content:space-between; align-items:center; gap:8px; color:#8b8b96; }
    .tmp-ming-status { margin-left:auto; color:#f2d06b; font-weight:600; }
    .tmp-ming-status.ok { color:#78c896; }
    .tmp-ming-status.err { color:#e0966a; }
    .tmp-ming-mode { color:#8b8b96; font-weight:400; }
    .tmp-ming-paste { height:84px; resize:vertical; }
    .tmp-ming-paste.used { border-color:#438e6c; }
    .tmp-ming-settings { display:flex; flex-direction:column; gap:6px; flex:0 0 auto; }
    .tmp-ming-menu { position:fixed; display:none; z-index:10000; background:#26262c; border:1px solid #565a60; border-radius:6px; padding:4px; box-shadow:0 6px 20px rgba(0,0,0,.5); }
    .tmp-ming-menu button { display:block; width:100%; text-align:left; border:0; background:transparent; }
  `;
  document.head.appendChild(style);
}

function aiLead(width, height, ratio, layerCount) {
  return [
    `这是一张 ${ratio} 的设计海报（画布 ${width}×${height}，共 ${layerCount} 层）。`,
    "请按 Ming-Image 官方 Figma-style JSON 格式，帮我扩写优化这份分层画框提示词。",
    "硬性要求：",
    "1. 顶层恰好两个键：canvas_settings、layers。",
    "2. canvas_settings 恰好三个键：aspect_ratio、ambient_lighting、image_style。",
    "3. layers 从背景到最上层排列；每层恰好四个键：description、coordinates、hierarchy_and_relation、color_specs。",
    "4. coordinates 是字符串，格式 \"cx: 0.500, cy: 0.500, w: 1.000, h: 1.000\"，全部归一化到 0-1。",
    "5. 需要印在图上的文字，用 Render the exact text \"...\" verbatim. 写在 description 里，逐字符原样保留且不重复。",
    "6. color_specs 是十六进制色值数组。",
    "只返回优化后的完整 JSON，不要解释。",
    "",
  ].join("\n");
}

function build(node) {
  if (node.__tmpMing) return;
  node.__tmpMing = true;
  ensureStyle();
  for (const name of FIELDS) hideComfyWidget(widget(node, name));

  const state = {
    layers: parseLayers(widget(node, "layers")?.value),
    selected: -1,
    drag: null,
    grid: true,
  };
  const root = document.createElement("div");
  root.className = "tmp-ming";

  // ---- 尺寸行 ----
  const sizeRow = document.createElement("div");
  sizeRow.className = "tmp-ming-size";
  function sizeField(label, name, fallback) {
    const wrap = document.createElement("label");
    wrap.className = "tmp-ming-field";
    wrap.style.flexDirection = "row";
    wrap.style.alignItems = "center";
    const span = document.createElement("span");
    span.textContent = label;
    const input = document.createElement("input");
    input.type = "number";
    input.min = "16"; input.max = "16384"; input.step = "16";
    input.value = String(linkedNumber(node, name, fallback));
    input.addEventListener("pointerdown", (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => e.stopPropagation());
    input.addEventListener("change", () => {
      const value = snapSize(input.value);
      input.value = String(value);
      const item = widget(node, name);
      if (item) item.value = value;
      syncAspectRatio();
      draw();
    });
    wrap.append(span, input);
    return { wrap, input, name };
  }
  const widthField = sizeField("宽度", "宽度", 1360);
  const heightField = sizeField("高度", "高度", 768);
  const ratioWrap = document.createElement("label");
  ratioWrap.className = "tmp-ming-field";
  ratioWrap.style.flexDirection = "row";
  ratioWrap.style.alignItems = "center";
  const ratioLabel = document.createElement("span");
  ratioLabel.textContent = "预设";
  const ratioSelect = document.createElement("select");
  const ratioEmpty = document.createElement("option");
  ratioEmpty.value = "";
  ratioEmpty.textContent = "选比例";
  ratioSelect.append(ratioEmpty);
  for (const [label, value] of ASPECTS) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = label;
    ratioSelect.append(option);
  }
  const mpInput = document.createElement("input");
  mpInput.type = "number";
  mpInput.min = "0.1"; mpInput.max = "16"; mpInput.step = "0.1";
  mpInput.value = "1";
  mpInput.style.width = "56px";
  mpInput.title = "百万像素";
  ratioSelect.addEventListener("pointerdown", (e) => e.stopPropagation());
  ratioSelect.addEventListener("change", () => {
    if (!ratioSelect.value) return;
    const [w, h] = calcSize(ratioSelect.value, mpInput.value);
    widthField.input.value = String(w); heightField.input.value = String(h);
    widget(node, "宽度").value = w; widget(node, "高度").value = h;
    syncAspectRatio();
    draw();
  });
  mpInput.addEventListener("change", () => ratioSelect.dispatchEvent(new Event("change")));
  ratioWrap.append(ratioLabel, ratioSelect, mpInput);
  sizeRow.append(ratioWrap, widthField.wrap, heightField.wrap);

  // ---- 顶部只留「整体风格」（对齐 MOSS 的整图描述位置）----
  // aspect_ratio 由预设 + 宽高自动生成，不单独给编辑框；环境光照移到下方属性区。
  const settings = document.createElement("div");
  settings.className = "tmp-ming-settings";
  function settingField(label, name, multiline) {
    const wrap = document.createElement("label");
    wrap.className = "tmp-ming-field";
    const span = document.createElement("span");
    span.append(document.createTextNode(label));
    const en = document.createElement("span");
    en.className = "tmp-ming-label-en";
    en.textContent = `  ${name}`;
    span.append(en);
    const input = document.createElement(multiline ? "textarea" : "input");
    if (!multiline) input.type = "text";
    input.value = String(widget(node, name)?.value || "");
    input.addEventListener("pointerdown", (e) => e.stopPropagation());
    input.addEventListener("keydown", (e) => e.stopPropagation());
    input.addEventListener("input", () => { const item = widget(node, name); if (item) item.value = input.value; });
    wrap.append(span, input);
    settings.append(wrap);
    return input;
  }
  const styleInput = settingField("整体风格", "image_style", true);
  const aspectRatio = { value: String(widget(node, "aspect_ratio")?.value || "") };
  function syncAspectRatio() {
    const ratio = ratioFromSize(widthField.input.value, heightField.input.value);
    aspectRatio.value = `${ratio}, ${widthField.input.value} × ${heightField.input.value} px`;
    const item = widget(node, "aspect_ratio");
    if (item) item.value = aspectRatio.value;
  }
  if (!aspectRatio.value.trim()) syncAspectRatio();

  // ---- 工具栏 ----
  const bar = document.createElement("div");
  bar.className = "tmp-ming-bar";
  const addBtn = button("新建层", "primary");
  const gridBtn = button("网格", "on");
  const upBtn = button("上移");
  const downBtn = button("下移");
  const deleteBtn = button("删除所选");
  const clearBtn = button("清空");
  const designAiBtn = button("复制给AI");
  const runBtn = button("生成图片", "primary");
  const againBtn = button("重新生成图片");
  addBtn.title = "新建一个官方 layer（layers 数组末尾）";
  upBtn.title = "往背景方向移动一层";
  downBtn.title = "往前景方向移动一层";
  designAiBtn.title = "复制按官方格式扩写画框的提示词";
  bar.append(addBtn, gridBtn, upBtn, downBtn, deleteBtn, clearBtn, designAiBtn, runBtn, againBtn);

  const menu = document.createElement("div");
  menu.className = "tmp-ming-menu";
  const menuAdd = button("新建层");
  const menuDelete = button("删除所选");
  menu.append(menuAdd, menuDelete);
  document.body.appendChild(menu);
  let menuPoint = null;

  // ---- 画布 ----
  const stageWrap = document.createElement("div");
  stageWrap.className = "tmp-ming-stage";
  const canvas = document.createElement("canvas");
  canvas.tabIndex = 0;
  stageWrap.appendChild(canvas);

  // ---- 选中层的四个官方字段 ----
  const form = document.createElement("div");
  form.className = "tmp-ming-form";
  function field(label, en, multiline, cls) {
    const wrap = document.createElement("label");
    wrap.className = "tmp-ming-field";
    const span = document.createElement("span");
    span.append(document.createTextNode(label));
    const enSpan = document.createElement("span");
    enSpan.className = "tmp-ming-label-en";
    enSpan.textContent = `  ${en}`;
    span.append(enSpan);
    const input = document.createElement(multiline ? "textarea" : "input");
    if (!multiline) { input.type = "text"; if (cls) input.className = cls; }
    wrap.append(span, input);
    return { wrap, input };
  }
  const descField = field("元素描述", "description", true);
  const relationField = field("层级与关系", "hierarchy_and_relation", true);
  const lightingField = field("环境光照", "ambient_lighting", true);
  lightingField.input.value = String(widget(node, "ambient_lighting")?.value || "");
  lightingField.input.addEventListener("pointerdown", (e) => e.stopPropagation());
  lightingField.input.addEventListener("keydown", (e) => e.stopPropagation());
  lightingField.input.addEventListener("input", () => {
    const item = widget(node, "ambient_lighting");
    if (item) item.value = lightingField.input.value;
  });

  const colorRow = document.createElement("div");
  colorRow.className = "tmp-ming-colors";
  const swatches = document.createElement("div");
  const addColor = button("+");
  addColor.title = "添加一个颜色";
  const colorEdit = document.createElement("input");
  colorEdit.type = "color";
  colorEdit.value = "#78c896";
  colorEdit.addEventListener("pointerdown", (e) => e.stopPropagation());
  colorEdit.addEventListener("click", (e) => e.stopPropagation());
  const hexEdit = document.createElement("input");
  hexEdit.type = "text";
  hexEdit.className = "hex";
  hexEdit.value = "#78C896";
  hexEdit.maxLength = 7;
  hexEdit.addEventListener("pointerdown", (e) => e.stopPropagation());
  hexEdit.addEventListener("keydown", (e) => e.stopPropagation());
  const confirmColor = button("确认", "primary");
  let colorIndex = 0;
  const colorLabel = document.createElement("span");
  colorLabel.append(document.createTextNode("颜色规格"));
  const colorEn = document.createElement("span");
  colorEn.className = "tmp-ming-label-en";
  colorEn.textContent = "  color_specs";
  colorLabel.append(colorEn);
  const picker = document.createElement("select");
  picker.title = "选择线框：被其他框压住时用它选中并置顶";
  picker.addEventListener("pointerdown", (e) => e.stopPropagation());
  picker.addEventListener("keydown", (e) => e.stopPropagation());
  colorRow.append(colorLabel, swatches, addColor, colorEdit, hexEdit, confirmColor, picker);
  colorEdit.addEventListener("input", () => { hexEdit.value = colorEdit.value.toUpperCase(); });
  hexEdit.addEventListener("change", () => {
    const v = String(hexEdit.value || "").trim();
    if (/^#[0-9a-f]{6}$/i.test(v)) { colorEdit.value = v; hexEdit.value = v.toUpperCase(); }
  });

  // ---- 粘贴提示词 ----
  const pasteLabel = document.createElement("div");
  pasteLabel.className = "tmp-ming-paste-label";
  const pasteName = document.createElement("span");
  pasteName.textContent = "提示词（贴完整官方 JSON 则原样透传）";
  const statusMark = document.createElement("span");
  statusMark.className = "tmp-ming-status";
  const pasteMark = document.createElement("span");
  pasteMark.className = "tmp-ming-mode";
  pasteLabel.append(pasteName, statusMark, pasteMark);
  const pasteBar = document.createElement("div");
  pasteBar.className = "tmp-ming-bar";
  const previewBtn = button("预览");
  const copyBtn = button("复制原文");
  const aiBtn = button("复制给AI");
  const pasteBtn = button("粘贴");
  const fillBtn = button("回填", "primary");
  const clearPaste = button("清空粘贴");
  pasteBar.append(previewBtn, copyBtn, aiBtn, pasteBtn, fillBtn, clearPaste);
  const paste = document.createElement("textarea");
  paste.className = "tmp-ming-paste";
  paste.placeholder = "点「预览」查看当前官方 JSON；把 AI 改好的 JSON 贴这里，「回填」写回画布；有内容时生成直接用这段。";
  paste.value = String(widget(node, "粘贴提示词")?.value || "");

  form.append(descField.wrap, relationField.wrap, lightingField.wrap, colorRow, pasteLabel, pasteBar, paste);
  root.append(sizeRow, settings, bar, stageWrap, form);
  for (const el of [form, paste, hexEdit]) {
    el.addEventListener("pointerdown", (e) => e.stopPropagation());
    el.addEventListener("keydown", (e) => e.stopPropagation());
  }
  const domWidget = node.addDOMWidget("tmp_ming_ui", "tmp_ming", root, { serialize: false, hideOnZoom: false });
  useDomLayout(domWidget, 760);

  let noticeTimer = 0;
  function setNotice(text, kind = "ok") {
    statusMark.textContent = text || "";
    statusMark.classList.toggle("ok", Boolean(text) && kind !== "err");
    statusMark.classList.toggle("err", Boolean(text) && kind === "err");
    if (noticeTimer) clearTimeout(noticeTimer);
    if (text) noticeTimer = setTimeout(() => {
      if (statusMark.textContent === text) { statusMark.textContent = ""; statusMark.classList.remove("ok", "err"); }
    }, 3500);
  }

  function writeLayers() {
    const item = widget(node, "layers");
    if (item) item.value = serializeLayers(state.layers);
  }
  let previewing = false;
  function writePaste() {
    const item = widget(node, "粘贴提示词");
    const pasted = previewing ? "" : paste.value;
    if (item) item.value = pasted;
    paste.classList.toggle("used", pasted.trim().length > 0);
    pasteMark.textContent = previewing ? "预览，生成仍按画布" : (pasted.trim() ? "生成时用这段" : "留空则按画布生成");
  }
  function compiled() {
    return JSON.stringify({
      canvas_settings: {
        aspect_ratio: aspectRatio.value,
        ambient_lighting: lightingField.input.value,
        image_style: styleInput.value,
      },
      layers: state.layers.map((layer) => ({
        description: layer.description || "",
        coordinates: layer.coordinates || "",
        hierarchy_and_relation: layer.hierarchy_and_relation || "",
        color_specs: (layer.color_specs || []).slice(0, 8),
      })),
    });
  }
  function showPreview() {
    let text = compiled();
    try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* noop */ }
    previewing = true;
    paste.value = text;
    writePaste();
    setNotice("已显示当前官方 JSON");
  }

  function selected() { return state.layers[state.selected] || null; }
  function defaultColors() { return ["#78C896", "#FFFFFF"]; }
  function ensureColors(layer) {
    if (!layer) return null;
    if (!Array.isArray(layer.color_specs) || !layer.color_specs.length) layer.color_specs = defaultColors();
    layer.color_specs = normalizeColors(layer.color_specs);
    return layer.color_specs;
  }
  function boxLabel(layer, index) {
    const brief = String(layer.description || "").replace(/\s+/g, " ").trim().slice(0, 12);
    return String(index + 1).padStart(2, "0") + (brief ? " · " + brief : " · 空层");
  }

  function syncForm() {
    const layer = selected();
    if (layer) ensureColors(layer);
    descField.input.disabled = relationField.input.disabled = !layer;
    descField.input.value = layer?.description || "";
    relationField.input.value = layer?.hierarchy_and_relation || "";
    const colors = layer?.color_specs || [];
    if (colorIndex >= colors.length) colorIndex = Math.max(0, colors.length - 1);
    swatches.innerHTML = "";
    colors.forEach((color, index) => {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "tmp-ming-swatch" + (index === colorIndex ? " on" : "");
      chip.style.background = color;
      chip.title = "点选后改色；右键删除";
      chip.addEventListener("pointerdown", (e) => e.stopPropagation());
      chip.addEventListener("click", (e) => {
        e.stopPropagation();
        colorIndex = index;
        colorEdit.value = colors[index].toLowerCase();
        hexEdit.value = colors[index];
        syncForm();
      });
      chip.addEventListener("contextmenu", (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!layer?.color_specs) return;
        layer.color_specs.splice(index, 1);
        colorIndex = Math.min(colorIndex, Math.max(0, layer.color_specs.length - 1));
        syncForm(); writeLayers(); draw();
      });
      swatches.appendChild(chip);
    });
    if (colors[colorIndex]) { colorEdit.value = colors[colorIndex].toLowerCase(); hexEdit.value = colors[colorIndex]; }
    const canEdit = Boolean(layer);
    colorEdit.disabled = hexEdit.disabled = confirmColor.disabled = addColor.disabled = !canEdit;
    upBtn.disabled = downBtn.disabled = deleteBtn.disabled = !layer;
    upBtn.disabled = upBtn.disabled || state.selected <= 0;
    downBtn.disabled = downBtn.disabled || state.selected >= state.layers.length - 1;
    gridBtn.classList.toggle("on", state.grid);
    const current = String(state.selected);
    picker.innerHTML = "";
    const emptyOpt = document.createElement("option");
    emptyOpt.value = "-1";
    emptyOpt.textContent = state.layers.length ? "选择框" : "暂无框";
    picker.appendChild(emptyOpt);
    state.layers.forEach((item, index) => {
      const option = document.createElement("option");
      option.value = String(index);
      option.textContent = boxLabel(item, index);
      picker.appendChild(option);
    });
    picker.value = current;
    if (picker.value !== current) picker.value = "-1";
    picker.disabled = !state.layers.length;
  }

  function stageOf(width, height) {
    const ratio = linkedNumber(node, "宽度", 1360) / linkedNumber(node, "高度", 768);
    let w = Math.max(1, width - 10);
    let h = w / ratio;
    if (h > height - 10) { h = Math.max(1, height - 10); w = h * ratio; }
    return { x: (width - w) / 2, y: (height - h) / 2, w, h };
  }
  function wrapText(ctx, text, maxWidth, maxLines) {
    const lines = [];
    let line = "";
    for (const char of String(text)) {
      if (char === "\n") { lines.push(line); line = ""; }
      else if (line && ctx.measureText(line + char).width > maxWidth) { lines.push(line); line = char; }
      else line += char;
      if (lines.length >= maxLines) break;
    }
    if (lines.length < maxLines && line) lines.push(line);
    return lines.slice(0, maxLines);
  }
  function draw() {
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(40, stageWrap.clientWidth || 320);
    const height = Math.max(40, stageWrap.clientHeight || 300);
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const stage = stageOf(width, height);
    ctx.fillStyle = "#1c1c20";
    ctx.fillRect(stage.x, stage.y, stage.w, stage.h);
    if (state.grid) {
      ctx.fillStyle = "rgba(255,255,255,0.10)";
      for (let x = stage.x + 8; x < stage.x + stage.w; x += 16)
        for (let y = stage.y + 8; y < stage.y + stage.h; y += 16) ctx.fillRect(x, y, 1.5, 1.5);
    }
    ctx.strokeStyle = "#4a4a52";
    ctx.strokeRect(stage.x + 0.5, stage.y + 0.5, stage.w - 1, stage.h - 1);
    function paint(layer, index) {
      const [y0, x0, y1, x1] = layer.bbox;
      const left = stage.x + (x0 / 1000) * stage.w;
      const top = stage.y + (y0 / 1000) * stage.h;
      const right = stage.x + (x1 / 1000) * stage.w;
      const bottom = stage.y + (y1 / 1000) * stage.h;
      const color = layer.color_specs?.[0] || "#78c896";
      ctx.fillStyle = color + "22";
      ctx.fillRect(left, top, right - left, bottom - top);
      ctx.strokeStyle = index === state.selected ? "#f2d06b" : color;
      ctx.lineWidth = index === state.selected ? 2 : 1;
      ctx.strokeRect(left + 0.5, top + 0.5, Math.max(1, right - left - 1), Math.max(1, bottom - top - 1));
      const tag = String(index + 1).padStart(2, "0");
      ctx.font = "10px system-ui, sans-serif";
      const tagWidth = Math.max(22, ctx.measureText(tag).width + 8);
      ctx.fillStyle = color;
      ctx.fillRect(left, top, tagWidth, 15);
      const rgb = parseInt(color.slice(1), 16);
      const ink = 0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255) > 150 ? "#141416" : "#ffffff";
      ctx.fillStyle = ink;
      ctx.fillText(tag, left + 4, top + 11);
      if (index === state.selected) {
        ctx.fillStyle = "#f2d06b";
        for (const [hx, hy] of [[left, top], [right, top], [left, bottom], [right, bottom]])
          ctx.fillRect(hx - HANDLE / 2, hy - HANDLE / 2, HANDLE, HANDLE);
      }
      const body = String(layer.description || "");
      if (body && bottom - top > 26 && right - left > 30) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(left + 3, top + 16, right - left - 6, bottom - top - 19);
        ctx.clip();
        ctx.font = "11px system-ui, sans-serif";
        ctx.fillStyle = "rgba(232,232,238,0.78)";
        const lines = wrapText(ctx, body, right - left - 8, Math.max(1, Math.floor((bottom - top - 22) / 13)));
        lines.forEach((line, i) => ctx.fillText(line, left + 5, top + 29 + i * 13));
        ctx.restore();
      }
    }
    // 选中的层最后画，视觉上置顶；不改变 layers 数组顺序（官方层级语义不变）。
    state.layers.forEach((layer, index) => { if (index !== state.selected) paint(layer, index); });
    if (state.selected >= 0 && state.layers[state.selected]) paint(state.layers[state.selected], state.selected);
    if (!state.layers.length) {
      ctx.fillStyle = "rgba(180,180,190,0.75)";
      ctx.font = "12px system-ui, sans-serif";
      ctx.fillText("右键新建层；拖动框可移动和缩放", stage.x + 10, stage.y + 22);
    }
  }

  function pointer(event) {
    const rect = canvas.getBoundingClientRect();
    const stage = stageOf(rect.width, rect.height);
    const sx = event.clientX - rect.left;
    const sy = event.clientY - rect.top;
    return { stage, sx, sy,
      nx: clamp(((sx - stage.x) / stage.w) * 1000, 0, 1000),
      ny: clamp(((sy - stage.y) / stage.h) * 1000, 0, 1000) };
  }
  function hit(point) {
    const { stage, sx, sy } = point;
    const near = (x, y) => Math.abs(sx - x) <= HANDLE && Math.abs(sy - y) <= HANDLE;
    // 与绘制顺序一致：选中的层优先命中，其次从最上层往下找。
    const order = [];
    if (state.selected >= 0 && state.layers[state.selected]) order.push(state.selected);
    for (let index = state.layers.length - 1; index >= 0; index -= 1) {
      if (index !== state.selected) order.push(index);
    }
    for (const index of order) {
      const [y0, x0, y1, x1] = state.layers[index].bbox;
      const left = stage.x + (x0 / 1000) * stage.w;
      const top = stage.y + (y0 / 1000) * stage.h;
      const right = stage.x + (x1 / 1000) * stage.w;
      const bottom = stage.y + (y1 / 1000) * stage.h;
      if (near(left, top)) return { index, mode: "resize-nw" };
      if (near(right, top)) return { index, mode: "resize-ne" };
      if (near(left, bottom)) return { index, mode: "resize-sw" };
      if (near(right, bottom)) return { index, mode: "resize-se" };
      if (sx >= left && sx <= right && sy >= top && sy <= bottom) return { index, mode: "move" };
    }
    return null;
  }
  function resizeBBox(start, mode, nx, ny) {
    let [y0, x0, y1, x1] = start;
    if (mode === "resize-nw") { y0 = Math.round(clamp(ny, 0, y1 - MIN_BOX)); x0 = Math.round(clamp(nx, 0, x1 - MIN_BOX)); }
    else if (mode === "resize-ne") { y0 = Math.round(clamp(ny, 0, y1 - MIN_BOX)); x1 = Math.round(clamp(nx, x0 + MIN_BOX, 1000)); }
    else if (mode === "resize-sw") { y1 = Math.round(clamp(ny, y0 + MIN_BOX, 1000)); x0 = Math.round(clamp(nx, 0, x1 - MIN_BOX)); }
    else { y1 = Math.round(clamp(ny, y0 + MIN_BOX, 1000)); x1 = Math.round(clamp(nx, x0 + MIN_BOX, 1000)); }
    return [y0, x0, y1, x1];
  }
  function cursorFor(mode) {
    if (mode === "resize-nw" || mode === "resize-se") return "nwse-resize";
    if (mode === "resize-ne" || mode === "resize-sw") return "nesw-resize";
    if (mode === "move") return "move";
    return "crosshair";
  }
  function finishBox(layer) {
    let [y0, x0, y1, x1] = layer.bbox;
    if (y1 - y0 < MIN_BOX) { y0 = clamp(y0, 0, 1000 - MIN_BOX); y1 = y0 + MIN_BOX; }
    if (x1 - x0 < MIN_BOX) { x0 = clamp(x0, 0, 1000 - MIN_BOX); x1 = x0 + MIN_BOX; }
    layer.bbox = [y0, x0, y1, x1];
  }
  function addLayer(at) {
    const h = 240; const w = 420;
    let y0; let x0;
    if (at) { y0 = clamp(Math.round(at.ny - h / 2), 0, 1000 - h); x0 = clamp(Math.round(at.nx - w / 2), 0, 1000 - w); }
    else { const shift = (state.layers.length % 6) * 22; y0 = clamp(160 + shift, 0, 1000 - h); x0 = clamp(120 + shift, 0, 1000 - w); }
    state.layers.push({
      description: "",
      coordinates: bboxToCoordinates([y0, x0, y0 + h, x0 + w]),
      hierarchy_and_relation: "",
      color_specs: defaultColors(),
      bbox: [y0, x0, y0 + h, x0 + w],
    });
    state.selected = state.layers.length - 1;
    syncForm(); writeLayers(); draw();
    setNotice("已新建层");
  }
  function deleteSelected() {
    if (state.selected < 0) { setNotice("没有选中的层", "err"); return; }
    state.layers.splice(state.selected, 1);
    state.selected = Math.min(state.selected, state.layers.length - 1);
    syncForm(); writeLayers(); draw();
    setNotice("已删除所选层");
  }
  function moveSelected(delta) {
    const index = state.selected;
    const target = index + delta;
    if (index < 0 || target < 0 || target >= state.layers.length) return;
    const [item] = state.layers.splice(index, 1);
    state.layers.splice(target, 0, item);
    state.selected = target;
    syncForm(); writeLayers(); draw();
    setNotice(delta < 0 ? "已往背景移动" : "已往前景移动");
  }
  function clearLayers() {
    if (!state.layers.length) { setNotice("画布已经是空的", "err"); return; }
    state.layers = []; state.selected = -1; state.drag = null;
    syncForm(); writeLayers(); draw();
    setNotice("已清空画布");
  }
  function hideMenu() { menu.style.display = "none"; menuPoint = null; }
  function showMenu(event, point) {
    event.preventDefault(); event.stopPropagation();
    menuPoint = point;
    menuDelete.disabled = state.selected < 0 && !hit(point);
    menu.style.display = "block";
    menu.style.left = `${Math.max(8, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 8))}px`;
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button === 2) return;
    hideMenu(); canvas.focus();
    const point = pointer(event);
    if (point.sx < point.stage.x || point.sx > point.stage.x + point.stage.w || point.sy < point.stage.y || point.sy > point.stage.y + point.stage.h) return;
    const found = hit(point);
    if (found) {
      canvas.setPointerCapture?.(event.pointerId);
      state.selected = found.index;
      state.drag = { mode: found.mode, index: found.index, origin: point, start: [...state.layers[found.index].bbox] };
      syncForm(); draw();
      return;
    }
    state.selected = -1; state.drag = null; syncForm(); draw();
  });
  canvas.addEventListener("pointermove", (event) => {
    const point = pointer(event);
    if (!state.drag) { canvas.style.cursor = cursorFor(hit(point)?.mode); return; }
    const drag = state.drag;
    const layer = state.layers[drag.index];
    if (!layer) return;
    canvas.style.cursor = cursorFor(drag.mode);
    if (drag.mode === "move") {
      const dx = Math.round(((point.sx - drag.origin.sx) / point.stage.w) * 1000);
      const dy = Math.round(((point.sy - drag.origin.sy) / point.stage.h) * 1000);
      const h = drag.start[2] - drag.start[0];
      const w = drag.start[3] - drag.start[1];
      const y0 = Math.round(clamp(drag.start[0] + dy, 0, 1000 - h));
      const x0 = Math.round(clamp(drag.start[1] + dx, 0, 1000 - w));
      layer.bbox = [y0, x0, y0 + h, x0 + w];
    } else if (String(drag.mode).startsWith("resize")) {
      layer.bbox = resizeBBox(drag.start, drag.mode, point.nx, point.ny);
    }
    layer.coordinates = bboxToCoordinates(layer.bbox);
    draw();
  });
  canvas.addEventListener("pointerup", (event) => {
    const drag = state.drag;
    state.drag = null;
    try { canvas.releasePointerCapture?.(event.pointerId); } catch { /* noop */ }
    canvas.style.cursor = cursorFor(hit(pointer(event))?.mode);
    if (!drag) { draw(); return; }
    finishBox(state.layers[drag.index]);
    state.layers[drag.index].coordinates = bboxToCoordinates(state.layers[drag.index].bbox);
    writeLayers(); syncForm(); draw();
  });
  canvas.addEventListener("pointercancel", () => { state.drag = null; canvas.style.cursor = "crosshair"; draw(); });
  canvas.addEventListener("contextmenu", (event) => {
    const point = pointer(event);
    const found = hit(point);
    if (found) { state.selected = found.index; syncForm(); draw(); }
    showMenu(event, point);
  });
  document.addEventListener("pointerdown", (event) => {
    if (!menu.contains(event.target) && event.target !== canvas) hideMenu();
  }, true);
  canvas.addEventListener("keydown", (event) => {
    if (state.selected < 0) return;
    if (event.key !== "Delete" && event.key !== "Backspace") return;
    event.preventDefault();
    deleteSelected();
  });

  descField.input.addEventListener("input", () => {
    const layer = selected(); if (!layer) return;
    layer.description = descField.input.value; writeLayers(); draw();
  });
  picker.addEventListener("change", () => {
    const index = Number(picker.value);
    state.selected = Number.isInteger(index) && index >= 0 && index < state.layers.length ? index : -1;
    syncForm(); draw();
  });
  relationField.input.addEventListener("input", () => {
    const layer = selected(); if (!layer) return;
    layer.hierarchy_and_relation = relationField.input.value; writeLayers();
  });
  addColor.addEventListener("click", () => {
    const layer = selected(); if (!layer) return;
    ensureColors(layer);
    if (layer.color_specs.length >= 8) return;
    layer.color_specs.push("#FFFFFF");
    colorIndex = layer.color_specs.length - 1;
    colorEdit.value = "#ffffff"; hexEdit.value = "#FFFFFF";
    syncForm(); writeLayers(); draw();
  });
  confirmColor.addEventListener("click", () => {
    const layer = selected();
    if (!layer) { setNotice("先选中一层", "err"); return; }
    ensureColors(layer);
    let value = String(hexEdit.value || colorEdit.value || "").trim();
    if (!/^#[0-9a-f]{6}$/i.test(value)) value = colorEdit.value;
    if (!/^#[0-9a-f]{6}$/i.test(value)) { setNotice("颜色格式要用 #RRGGBB", "err"); return; }
    value = value.toUpperCase();
    while (layer.color_specs.length <= colorIndex) layer.color_specs.push("#FFFFFF");
    layer.color_specs[colorIndex] = value;
    colorEdit.value = value.toLowerCase(); hexEdit.value = value;
    syncForm(); writeLayers(); draw();
    setNotice("已确认颜色");
  });
  addBtn.addEventListener("click", () => addLayer());
  gridBtn.addEventListener("click", () => { state.grid = !state.grid; syncForm(); draw(); });
  upBtn.addEventListener("click", () => moveSelected(-1));
  downBtn.addEventListener("click", () => moveSelected(1));
  deleteBtn.addEventListener("click", deleteSelected);
  clearBtn.addEventListener("click", clearLayers);
  menuAdd.addEventListener("click", () => { const at = menuPoint; hideMenu(); addLayer(at); });
  menuDelete.addEventListener("click", () => { hideMenu(); deleteSelected(); });
  designAiBtn.addEventListener("click", async () => {
    const ok = await copyText(aiLead(snapSize(widthField.input.value), snapSize(heightField.input.value), ratioFromSize(widthField.input.value, heightField.input.value), state.layers.length));
    setNotice(ok ? "已复制官方格式扩写提示" : "复制失败", ok ? "ok" : "err");
  });
  previewBtn.addEventListener("click", showPreview);
  copyBtn.addEventListener("click", async () => {
    const ok = await copyText(compiled());
    setNotice(ok ? "已复制原文" : "复制失败", ok ? "ok" : "err");
  });
  aiBtn.addEventListener("click", async () => {
    const lead = aiLead(snapSize(widthField.input.value), snapSize(heightField.input.value), ratioFromSize(widthField.input.value, heightField.input.value), state.layers.length);
    const ok = await copyText(lead + "\n当前 JSON：\n" + compiled());
    setNotice(ok ? "已复制给 AI" : "复制失败", ok ? "ok" : "err");
  });
  pasteBtn.addEventListener("click", async () => {
    const text = await readClipboard();
    if (text == null) { setNotice("无法读取剪贴板，请直接 Ctrl+V", "err"); paste.focus(); return; }
    previewing = false; paste.value = text; writePaste();
    setNotice(text.trim() ? "已粘贴" : "剪贴板为空", text.trim() ? "ok" : "err");
  });
  fillBtn.addEventListener("click", () => {
    const data = extractJson(paste.value);
    if (!data || !Array.isArray(data.layers)) { setNotice("没读到官方 JSON 的 layers", "err"); return; }
    state.layers = parseLayers(JSON.stringify(data.layers));
    state.selected = state.layers.length ? 0 : -1; state.drag = null;
    const cs = data.canvas_settings || {};
    if (cs.aspect_ratio != null) { aspectRatio.value = String(cs.aspect_ratio); widget(node, "aspect_ratio").value = aspectRatio.value; }
    if (cs.ambient_lighting != null) { lightingField.input.value = String(cs.ambient_lighting); widget(node, "ambient_lighting").value = lightingField.input.value; }
    if (cs.image_style != null) { styleInput.value = String(cs.image_style); widget(node, "image_style").value = styleInput.value; }
    previewing = true; writePaste(); writeLayers(); syncForm(); draw();
    setNotice(`已回填 ${state.layers.length} 层`);
  });
  paste.addEventListener("input", () => { previewing = false; writePaste(); });
  clearPaste.addEventListener("click", () => { previewing = false; paste.value = ""; writePaste(); setNotice("已清空粘贴"); });

  async function run(reroll) {
    writeLayers(); writePaste();
    for (const field of [widthField, heightField]) {
      const value = snapSize(field.input.value);
      field.input.value = String(value);
      const item = widget(node, field.name);
      if (item) item.value = value;
    }
    syncAspectRatio();
    if (reroll) rerollSeeds(downstream(node));
    runBtn.disabled = againBtn.disabled = true;
    setNotice("正在加入队列…");
    try {
      const result = await app.graphToPrompt();
      const prompt = result?.output;
      if (!prompt) throw new Error("没有拿到可执行的工作流");
      const targets = downstream(node).filter(isOutputNode).map((n) => String(n.id));
      const body = { client_id: api.clientId || api.initialClientId || "", prompt };
      if (targets.length) body.partial_execution_targets = targets;
      const response = await api.fetchApi("/prompt", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      let payload = {};
      try { payload = await response.json(); } catch { /* noop */ }
      if (!response.ok) throw new Error(payload?.error?.message || "队列失败");
      setNotice(payload.prompt_id ? "已加入队列" : "已提交");
    } catch (error) {
      setNotice(String(error?.message || error || "生成失败"), "err");
    } finally {
      runBtn.disabled = againBtn.disabled = false;
    }
  }
  runBtn.addEventListener("click", () => run(false));
  againBtn.addEventListener("click", () => run(true));

  node.__tmpMingReload = () => {
    state.layers = parseLayers(widget(node, "layers")?.value);
    state.selected = -1; state.drag = null;
    paste.value = String(widget(node, "粘贴提示词")?.value || "");
    aspectRatio.value = String(widget(node, "aspect_ratio")?.value || "");
    lightingField.input.value = String(widget(node, "ambient_lighting")?.value || "");
    styleInput.value = String(widget(node, "image_style")?.value || "");
    if (!aspectRatio.value.trim()) syncAspectRatio();
    widthField.input.value = String(linkedNumber(node, "宽度", 1360));
    heightField.input.value = String(linkedNumber(node, "高度", 768));
    for (const name of FIELDS) hideComfyWidget(widget(node, name));
    writePaste(); syncForm(); draw();
  };

  writePaste(); syncForm(); draw();
  if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => draw()).observe(stageWrap);
  for (const name of FIELDS) hideComfyWidget(widget(node, name));
  const width = clamp(Number(node.size?.[0]) || 860, 760, 920);
  const height = Math.max(Number(node.size?.[1]) || 1160, 1080);
  node.setSize([width, height]);
  requestAnimationFrame(() => {
    for (const name of FIELDS) hideComfyWidget(widget(node, name));
    const wrap = root.parentElement;
    if (wrap) { wrap.style.width = "100%"; wrap.style.maxWidth = "100%"; wrap.style.boxSizing = "border-box"; wrap.style.overflow = "hidden"; }
    node.setDirtyCanvas?.(true, true);
  });
}

app.registerExtension({
  name: "TE.ManPro.MingBox",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE_CLASS) return;
    const onCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      const result = onCreated?.apply(this, arguments);
      try { build(this); } catch (error) { console.error("[feimao tools Ming画框]", error); }
      return result;
    };
    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      const result = onConfigure?.apply(this, arguments);
      const node = this;
      const reload = () => node.__tmpMingReload?.();
      queueMicrotask(reload);
      setTimeout(reload, 0);
      return result;
    };
  },
});
