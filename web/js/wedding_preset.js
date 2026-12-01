// 婚纱照预设节点：按「参考模式」显示带标注的自定义上传区
//   单张合照参考   -> 一个上传区「合照（一张两人的合照）」
//   两张单人照参考 -> 两个上传区「男士单人照」「女士单人照」
// 不再使用 ComfyUI 原生 image_upload 控件（它会额外生成下拉框+上传按钮+预览图 DOM，藏不干净）。
// 三个字符串 widget（合照图/男士图/女士图）只存文件名并参与序列化，界面上隐藏。

import { app } from "../../../scripts/app.js";
import { api } from "../../../scripts/api.js";
import { hideComfyWidget, useDomLayout } from "./hide_widget.js";

const NODE_CLASS = "feimao_tools_Wedding_Preset";
const SINGLE = "单张合照参考";

// slot: widget 名 -> 面板标注（badge 大字 + 副标题，配色一眼区分）
const SLOTS = [
  { key: "合照图", badge: "合 照", label: "一张两人的合照", cls: "group" },
  { key: "男士图", badge: "男 士", label: "只含男士的单人照", cls: "male" },
  { key: "女士图", badge: "女 士", label: "只含女士的单人照", cls: "female" },
];

const COLORS = {
  panel: "rgba(18,18,18,.55)",
  border: "rgba(255,255,255,.14)",
  text: "#d7dee8",
  dim: "#9aa4b2",
  accent: "#d9842a",
};

// 徽章配色：男=蓝、女=粉、合照=绿
const BADGE_COLORS = {
  male:   { bg: "rgba(56,132,255,.30)", line: "#5aa0ff", fg: "#bcd9ff" },
  female: { bg: "rgba(236,96,164,.30)", line: "#f08cbe", fg: "#ffd0e6" },
  group:  { bg: "rgba(64,190,140,.30)", line: "#5fd0a0", fg: "#c6f5df" },
};

function widgetByName(node, name) {
  return node.widgets?.find((w) => w?.name === name);
}

// 后端未重启时，前端仍按旧 image_upload 类型生成「选择要上传的文件」按钮 +
// 大预览图两块残留 DOM。这里在节点范围内把它们强制隐藏（不误伤自定义面板）。
function hasNativeResidue(el) {
  if (!el || !el.querySelectorAll) return false;
  const imgs = [...el.querySelectorAll("img")].filter(
    (i) => !i.closest(".wp-root") && /\/view|filename=/.test(i.getAttribute("src") || "")
  );
  if (imgs.length) return true;
  return [...el.querySelectorAll("button, input[type=file]")].some((b) =>
    b.tagName === "INPUT" || /选择要上传的文件|Select file to upload|Choose File/i.test((b.textContent || "").trim())
  );
}

function purgeNativeUploadDom(node) {
  const root = node.__wpRoot;
  if (!root) return;

  // 从自定义面板向上找第一个同时包含残留 DOM 的祖先（即节点 content 容器）
  let host = root.parentElement;
  for (let i = 0; i < 8 && host; i++) {
    if (host !== root && hasNativeResidue(host)) break;
    host = host.parentElement;
  }
  if (!host) return;

  // 1) 原生上传按钮（含其所在 widget 行）
  host.querySelectorAll("button, input[type=file]").forEach((el) => {
    if (el.closest(".wp-root")) return;
    const t = (el.textContent || "").trim();
    if (el.tagName === "INPUT" || /选择要上传的文件|Select file to upload|Choose File/i.test(t)) {
      el.style.setProperty("display", "none", "important");
      const row = el.parentElement;
      if (row) row.style.setProperty("display", "none", "important");
    }
  });

  // 2) 原生预览图：/view?filename=... 且不在自定义面板内
  host.querySelectorAll("img").forEach((img) => {
    if (img.closest(".wp-root")) return;
    const src = img.getAttribute("src") || "";
    if (src.includes("/view") || src.includes("filename=")) {
      img.style.setProperty("display", "none", "important");
      const box = img.parentElement;
      if (box) box.style.setProperty("display", "none", "important");
    }
  });
}

function schedulePurge(node) {
  const run = () => purgeNativeUploadDom(node);
  requestAnimationFrame(run);
  setTimeout(run, 50);
  setTimeout(run, 300);
  setTimeout(run, 1000);
}

function setWidgetValue(node, name, value) {
  const w = widgetByName(node, name);
  if (!w) return;
  w.value = value;
  w.callback?.(value);
  node.setDirtyCanvas?.(true, true);
}

function currentSlots(node) {
  const mode = widgetByName(node, "参考模式")?.value ?? SINGLE;
  return mode === SINGLE ? SLOTS.slice(0, 1) : SLOTS.slice(1);
}

function ensureStyle() {
  if (document.getElementById("wp-upload-style")) return;
  const el = document.createElement("style");
  el.id = "wp-upload-style";
  el.textContent = `
    .wp-root { width:100%; height:100%; box-sizing:border-box; display:flex; flex-direction:row;
      gap:8px; padding:6px 4px 4px; color:${COLORS.text}; font:12px/1.4 sans-serif; pointer-events:auto; }
    .wp-slot { flex:1 1 0; min-width:0; box-sizing:border-box; border:1px solid ${COLORS.border}; border-radius:10px;
      background:${COLORS.panel}; padding:8px; display:flex; flex-direction:column; gap:6px; }
    .wp-slot.dragover { outline:2px dashed ${COLORS.accent}; outline-offset:-4px; }
    .wp-badge { display:flex; align-items:center; justify-content:center; gap:6px; height:30px;
      border:1px solid var(--wp-line); background:var(--wp-bg); color:var(--wp-fg);
      border-radius:8px; font-size:17px; font-weight:800; letter-spacing:1px; }
    .wp-label { font-size:11px; color:${COLORS.dim}; text-align:center; }
    .wp-thumb { width:100%; height:150px; box-sizing:border-box; border-radius:8px; overflow:hidden;
      background:rgba(0,0,0,.35); display:flex; align-items:center; justify-content:center;
      color:${COLORS.dim}; font-size:11px; text-align:center; padding:4px; }
    .wp-thumb img { width:100%; height:100%; object-fit:contain; display:block; }
    .wp-row { display:flex; flex-direction:column; gap:4px; align-items:stretch; }
    .wp-btn { width:100%; height:28px; padding:0 8px; border:1px solid var(--wp-line);
      background:var(--wp-bg); color:var(--wp-fg); border-radius:6px; cursor:pointer;
      font-size:12px; font-weight:600; }
    .wp-btn:hover { filter:brightness(1.3); }
    .wp-btn:disabled { opacity:.6; cursor:default; }
    .wp-name { width:100%; text-align:center; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
      color:${COLORS.dim}; font-size:11px; }
  `;
  document.head.append(el);
}

function previewUrl(filename) {
  const name = String(filename || "");
  if (!name || name.startsWith("（")) return "";
  const parts = name.split("/");
  const file = parts.pop();
  const sub = parts.join("/");
  const base = api.apiURL ? api.apiURL("/view") : "/view";
  const query = new URLSearchParams({ filename: file, subfolder: sub, type: "input", t: String(Date.now()) });
  return `${base}?${query.toString()}`;
}

async function uploadImage(file) {
  const body = new FormData();
  body.append("image", file, file.name);
  body.append("type", "input");
  body.append("subfolder", "");
  body.append("overwrite", "true");
  const resp = await api.fetchApi("/upload/image", { method: "POST", body });
  if (!resp.ok) throw new Error(`上传失败：HTTP ${resp.status}`);
  const data = await resp.json();
  const name = data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
  return name || file.name;
}

function makeSlot(node, slot, refresh) {
  const w = widgetByName(node, slot.key);
  const box = document.createElement("div");
  box.className = "wp-slot";
  const c = BADGE_COLORS[slot.cls] || BADGE_COLORS.group;
  box.style.setProperty("--wp-bg", c.bg);
  box.style.setProperty("--wp-line", c.line);
  box.style.setProperty("--wp-fg", c.fg);

  const badge = document.createElement("div");
  badge.className = "wp-badge";
  badge.textContent = slot.badge;

  const label = document.createElement("div");
  label.className = "wp-label";
  label.textContent = slot.label;

  const thumb = document.createElement("div");
  thumb.className = "wp-thumb";

  const row = document.createElement("div");
  row.className = "wp-row";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "wp-btn";
  btn.textContent = "上传图片";
  const nameEl = document.createElement("span");
  nameEl.className = "wp-name";

  const fileInput = document.createElement("input");
  fileInput.type = "file";
  fileInput.accept = "image/*";
  fileInput.style.display = "none";

  const doUpload = async (file) => {
    if (!file) return;
    btn.textContent = "上传中…";
    btn.disabled = true;
    try {
      const name = await uploadImage(file);
      setWidgetValue(node, slot.key, name);
      refresh();
    } catch (err) {
      nameEl.textContent = `上传失败：${err.message || err}`;
      btn.textContent = "重试上传";
    } finally {
      btn.disabled = false;
      fileInput.value = "";
    }
  };

  fileInput.addEventListener("change", () => doUpload(fileInput.files?.[0]));
  btn.addEventListener("pointerdown", (e) => e.stopPropagation());
  btn.addEventListener("mousedown", (e) => e.stopPropagation());
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    fileInput.click();
  });

  box.addEventListener("dragover", (e) => {
    if (!e.dataTransfer) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "copy";
    box.classList.add("dragover");
  });
  box.addEventListener("dragleave", (e) => {
    if (!box.contains(e.relatedTarget)) box.classList.remove("dragover");
  });
  box.addEventListener("drop", (e) => {
    e.preventDefault();
    e.stopPropagation();
    box.classList.remove("dragover");
    doUpload(e.dataTransfer?.files?.[0]);
  });

  box.append(badge, label, thumb, row, fileInput);
  row.append(btn, nameEl);

  const paint = () => {
    const filename = w?.value || "";
    thumb.replaceChildren();
    if (filename && !filename.startsWith("（")) {
      const img = document.createElement("img");
      img.src = previewUrl(filename);
      img.alt = filename;
      thumb.append(img);
      nameEl.textContent = filename.split("/").pop();
      btn.textContent = "更换图片";
    } else {
      thumb.textContent = "尚未上传图片（可点按钮或拖入）";
      nameEl.textContent = "";
      btn.textContent = "上传图片";
    }
  };

  paint();
  return { box, paint };
}

function setup(node) {
  if (node.__feimaoWeddingUpload) return;
  node.__feimaoWeddingUpload = true;
  ensureStyle();

  // 隐藏三个只存文件名的字符串 widget
  for (const slot of SLOTS) hideComfyWidget(widgetByName(node, slot.key), true);

  const root = document.createElement("div");
  root.className = "wp-root";
  node.__wpRoot = root;

  const refresh = () => {
    root.replaceChildren();
    for (const slot of currentSlots(node)) {
      root.append(makeSlot(node, slot, refresh).box);
    }
    node.setDirtyCanvas?.(true, false);
  };

  const dom = node.addDOMWidget("wp_upload_panel", "wp_upload_panel", root, {
    serialize: false,
    hideOnZoom: false,
  });
  dom.serialize = false;
  useDomLayout(dom, 250, 340);

  node.__feimaoWeddingRefresh = refresh;

  // 参考模式切换 -> 重建上传区（合照 1 个 / 单人 2 个）
  const mode = widgetByName(node, "参考模式");
  if (mode) {
    const prev = mode.callback;
    mode.callback = function () {
      const result = prev?.apply(this, arguments);
      refresh();
      return result;
    };
  }
  // 兜底：有些前端路径直接改 value 不走 callback，绘制时比对一次
  const prevDraw = node.onDrawBackground;
  node.onDrawBackground = function () {
    const current = widgetByName(this, "参考模式")?.value ?? SINGLE;
    if (current !== this.__feimaoWeddingMode) {
      this.__feimaoWeddingMode = current;
      refresh();
    }
    return prevDraw?.apply(this, arguments);
  };
  node.__feimaoWeddingMode = mode?.value ?? SINGLE;

  refresh();
  schedulePurge(node);

  // 后端未重启时原生 DOM 可能在稍后（工作流加载、窗口缩放）重新出现，绘制时低频清理
  let lastPurge = 0;
  const prevDraw2 = node.onDrawBackground;
  node.onDrawBackground = function () {
    const now = Date.now();
    if (now - lastPurge > 800) {
      lastPurge = now;
      purgeNativeUploadDom(this);
    }
    return prevDraw2?.apply(this, arguments);
  };
}

app.registerExtension({
  name: "feimao.tools.weddingPreset",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE_CLASS) return;

    // 兼容后端尚未重启的情况：旧进程的 object_info 里这三个参数还是
    // image_upload（文件名列表），新版前端会据此生成「下拉框 + 选择要上传的文件
    // 按钮 + 预览图」三块 DOM，其中后两块漏在自定义面板外面。
    // 在注册阶段直接把类型改成 STRING：前端不再创建原生上传控件，
    // 自定义面板照常写入文件名字符串，后端 build 两种版本都能读。
    const required = nodeData?.input?.required;
    if (required) {
      for (const slot of SLOTS) {
        const spec = required[slot.key];
        if (!spec) continue;
        const type = Array.isArray(spec) ? spec[0] : spec;
        if (type !== "STRING") required[slot.key] = ["STRING", { default: "" }];
      }
    }

    const created = nodeType.prototype.onNodeCreated;
    const configured = nodeType.prototype.onConfigure;

    nodeType.prototype.onNodeCreated = function () {
      const result = created?.apply(this, arguments);
      setup(this);
      return result;
    };
    nodeType.prototype.onConfigure = function () {
      const result = configured?.apply(this, arguments);
      setup(this);
      this.__feimaoWeddingRefresh?.();
      return result;
    };
  },
});
