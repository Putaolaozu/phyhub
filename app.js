/* 永久章节 ID：由 curriculum.js 中的 SECTION_ID_MAP 管理，不依赖章节排序。 */
function sectionKey(mId, chapterTitle, sectionTitle) {
  return [mId, chapterTitle, sectionTitle].join("|");
}
function secId(mId, cIdx, sIdx) {
  const m = CURRICULUM.find((item) => item.id === mId);
  const chapter = m?.chapters?.[cIdx];
  const sectionTitle = chapter?.sections?.[sIdx];
  if (!m || !chapter || sectionTitle == null)
    return `${mId}-unknown-${cIdx}-${sIdx}`;
  const key = sectionKey(mId, chapter.title, sectionTitle);
  return SECTION_ID_MAP[key] || `${mId}-s-${fallbackStableHash(key)}`;
}
function fallbackStableHash(value) {
  // FNV-1a；SECTION_ID_MAP 是正式 ID 来源，此哈希仅用于新添但尚未登记的章节。
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}
const ALL_SECTIONS = [];
CURRICULUM.forEach((m) => {
  m.chapters.forEach((c, ci) => {
    c.sections.forEach((s, si) => {
      ALL_SECTIONS.push({
        id: secId(m.id, ci, si),
        legacyId: `${m.id}-c${ci}-s${si}`,
        mId: m.id,
        mName: m.name,
        color: m.color,
        cIdx: ci,
        cTitle: c.title,
        sIdx: si,
        title: s,
      });
    });
  });
});
const SEC_MAP = Object.fromEntries(ALL_SECTIONS.map((s) => [s.id, s]));
const LEGACY_TO_STABLE_ID = Object.fromEntries(
  ALL_SECTIONS.map((s) => [s.legacyId, s.id]),
);
const STABLE_TO_LEGACY_ID = Object.fromEntries(
  ALL_SECTIONS.map((s) => [s.id, s.legacyId]),
);
function normalizeSectionId(id) {
  return LEGACY_TO_STABLE_ID[id] || id;
}

/* ==================== 上传类别 ==================== */
const CATS = [
  {
    key: "courseware",
    label: "课件",
    color: "#3457d5",
    accept: ".ppt,.pptx,.pdf,.key,.odp,.doc,.docx",
    hint: "PPT / PDF 课件",
    icon: "courseware",
  },
  {
    key: "video",
    label: "视频",
    color: "#db2777",
    accept: "video/*,.mp4,.mkv,.avi,.mov,.webm",
    hint: "课堂实录 / 微课视频",
    icon: "video",
  },
  {
    key: "animation",
    label: "动画",
    color: "#0891b2",
    accept: ".gif,.html,.mp4,.webm,.svg",
    hint: "仿真 / 交互动画",
    icon: "animation",
  },
  {
    key: "homework",
    label: "作业",
    color: "#0e9f8e",
    accept: ".pdf,.doc,.docx,.png,.jpg,.jpeg,.zip,.rar",
    hint: "作业文件 / 练习卷",
    icon: "homework",
  },
  {
    key: "mistakes",
    label: "易错题",
    color: "#d97706",
    accept: ".pdf,.doc,.docx,.png,.jpg,.jpeg,.zip,.rar",
    hint: "易错题集 / 错题图片",
    icon: "mistakes",
  },
];

/* ==================== 试卷合集（独立于章节目录，按模块 → 试卷类型集中管理） ==================== */
const EXAM_COLLECTION_ID = "__exam_collection__";
const EXAM_ICON = "exam";
const EXAM_SUBCATS = [
  {
    key: "weekly",
    label: "周测卷",
    icon: "weekly",
  },
  {
    key: "big",
    label: "大型考试卷",
    icon: "exam",
  },
  {
    key: "holiday",
    label: "假期作业",
    icon: "holiday",
  },
];
const EXAM_MODULES = [
  { id: "bx1", label: "必修一", color: "#3457d5" },
  { id: "bx2", label: "必修二", color: "#0e9f8e" },
  { id: "bx3", label: "必修三", color: "#d97706" },
  { id: "xb1", label: "选择性必修1", color: "#7c3aed" },
  { id: "xb2", label: "选择性必修2", color: "#db2777" },
  { id: "xb3", label: "选择性必修3", color: "#0891b2" },
];
const EXAM_OTHER = {
  key: "exam_other",
  label: "综合 / 高考真题",
  color: "#6366f1",
};
const EXAM_CATS = [];
EXAM_MODULES.forEach((m) =>
  EXAM_SUBCATS.forEach((sc) => {
    EXAM_CATS.push({
      key: `exam_${m.id}_${sc.key}`,
      label: sc.label,
      color: m.color,
      accept: ".pdf,.doc,.docx,.png,.jpg,.jpeg,.zip,.rar",
      hint: "点击或拖拽上传",
      icon: sc.icon,
    });
  }),
);
EXAM_CATS.push({
  ...EXAM_OTHER,
  accept: ".pdf,.doc,.docx,.png,.jpg,.jpeg,.zip,.rar",
  hint: "跨册综合卷 / 高考真题",
  icon: EXAM_ICON,
});

/* ==================== SMB 公共资源存储 + IndexedDB 授权句柄 ====================
   真实文件与公共索引均保存在学校 SMB 共享目录；IndexedDB 仅保存目录句柄。
   教学反思仍按原模板保存在当前浏览器 localStorage（个人数据）。
*/
const HANDLE_DB = "PhysicsWorkbenchConnectionDB";
const HANDLE_STORE = "settings";
const HANDLE_KEY = "smbRootDirectory";
const PLATFORM_DIR = "_物理科组平台";
const RESOURCE_DIR = "resources";
const FILE_DIR = "files";
let connectionDb = null;
let rootHandle = null;
let connectionState = "none"; // none | needs-permission | needs-reselect | connecting | connected
let fileMeta = [];
let corruptedIndexCount = 0;
let uploadInProgress = false;
let batchMode = false;
const selectedResourceIds = new Set();
let trashRecords = [];
const TXT_PREFIX = "phywb_txt_";

function openConnectionDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(HANDLE_DB, 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(HANDLE_STORE))
        d.createObjectStore(HANDLE_STORE, { keyPath: "key" });
    };
    req.onsuccess = () => {
      connectionDb = req.result;
      resolve(connectionDb);
    };
    req.onerror = () => reject(req.error);
  });
}
function saveDirectoryHandle(handle) {
  return new Promise((resolve, reject) => {
    const tx = connectionDb.transaction(HANDLE_STORE, "readwrite");
    tx.objectStore(HANDLE_STORE).put({ key: HANDLE_KEY, handle });
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
}
function loadDirectoryHandle() {
  return new Promise((resolve, reject) => {
    const req = connectionDb
      .transaction(HANDLE_STORE, "readonly")
      .objectStore(HANDLE_STORE)
      .get(HANDLE_KEY);
    req.onsuccess = () => resolve(req.result?.handle || null);
    req.onerror = () => reject(req.error);
  });
}
function getText(sid) {
  try {
    let raw = localStorage.getItem(TXT_PREFIX + sid);
    // 兼容旧版按章节位置生成的本机教学记录 ID，首次读取时迁移到永久 ID。
    if (!raw && STABLE_TO_LEGACY_ID[sid]) {
      const legacyKey = TXT_PREFIX + STABLE_TO_LEGACY_ID[sid];
      raw = localStorage.getItem(legacyKey);
      if (raw) {
        localStorage.setItem(TXT_PREFIX + sid, raw);
        localStorage.removeItem(legacyKey);
      }
    }
    return JSON.parse(raw || "{}");
  } catch (e) {
    console.warn("读取教学记录失败", sid, e);
    return {};
  }
}
function setText(sid, obj) {
  localStorage.setItem(
    TXT_PREFIX + sid,
    JSON.stringify({ ...obj, updatedAt: Date.now() }),
  );
}
function filesOf(sid, cat) {
  return fileMeta
    .filter(
      (f) =>
        (Array.isArray(f.sectionIds) ? f.sectionIds : [f.sectionId]).includes(
          sid,
        ) && f.cat === cat,
    )
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}
function fileCountOf(sid) {
  return fileMeta.filter((f) =>
    (Array.isArray(f.sectionIds) ? f.sectionIds : [f.sectionId]).includes(sid),
  ).length;
}
function hasNoteOf(sid) {
  const t = getText(sid);
  return !!(
    (t.mistakes && t.mistakes.trim()) ||
    (t.reflection && t.reflection.trim())
  );
}
function examFileCount() {
  return fileMeta.filter((f) => f.sectionId === EXAM_COLLECTION_ID).length;
}

function updateWelcomeScreen(message = "") {
  const screen = $("welcomeScreen");
  const status = $("welcomeStatus");
  const button = $("btnWelcomeConnect");
  if (!screen) return;

  const connected = connectionState === "connected";
  screen.classList.toggle("is-hidden", connected);
  screen.setAttribute("aria-hidden", connected ? "true" : "false");

  if (status && message) status.textContent = message;
  if (button) {
    if (connectionState === "connecting") {
      button.disabled = true;
      button.querySelector("span").textContent = "正在连接…";
    } else {
      button.disabled = false;
      button.querySelector("span").textContent =
        connectionState === "needs-permission"
          ? "恢复上次连接"
          : connectionState === "needs-reselect"
            ? "重新选择网盘"
            : rootHandle
              ? "恢复上次连接"
              : "选择学校网盘";
    }
  }
}

function updateConnectionUI(
  message,
  connected = connectionState === "connected",
) {
  const status = $("connectionStatus"),
    btn = $("btnConnect"),
    refresh = $("btnRefresh"),
    check = $("btnCheckIndex");
  if (status) status.textContent = message;
  updateWelcomeScreen(
    connectionState === "connected"
      ? "网盘已连接，正在进入工作台…"
      : connectionState === "connecting"
        ? "正在连接并初始化共享资源目录，请稍候…"
        : connectionState === "needs-permission"
          ? "已找到上次使用的网盘，请授权恢复访问。"
          : connectionState === "needs-reselect"
            ? "上次使用的目录暂时无法访问，请重新选择科组共享文件夹。"
            : message || "首次使用，请先连接学校网盘。",
  );
  if (btn) {
    if (connected || connectionState === "connected") {
      btn.textContent = "更换网盘";
      btn.title = "选择另一个学校共享目录";
    } else if (connectionState === "needs-reselect") {
      btn.textContent = "重新选择网盘";
      btn.title = "上次目录无法访问，请重新选择共享目录";
    } else if (rootHandle) {
      btn.textContent = "恢复连接";
      btn.title = "恢复上次选择的学校共享目录授权";
    } else {
      btn.textContent = "连接网盘";
      btn.title = "选择学校共享目录";
    }
  }
  if (refresh)
    refresh.disabled = !(connected || connectionState === "connected");
  if (check) check.disabled = !(connected || connectionState === "connected");
}
async function permissionState(handle) {
  try {
    return await handle.queryPermission({ mode: "readwrite" });
  } catch (e) {
    return "prompt";
  }
}
async function requestWritePermission(handle) {
  // 必须从点击等用户手势触发；不在页面启动时主动弹出系统授权窗口。
  try {
    const state = await handle.requestPermission({ mode: "readwrite" });
    return state === "granted";
  } catch (e) {
    console.warn("申请目录读写权限失败", e);
    return false;
  }
}
async function ensureConnectedForWrite() {
  if (!rootHandle || connectionState !== "connected")
    throw new Error("请先连接学校网盘");
  if (!(await requestWritePermission(rootHandle))) {
    connectionState = "needs-permission";
    updateConnectionUI("网盘授权已失效，请点击“恢复连接”", false);
    throw new Error("网盘读写权限未获批准，请重新授权");
  }
}
async function chooseShareDirectory() {
  if (uploadInProgress) {
    toast("上传过程中不能切换网盘，请等待上传完成");
    return;
  }
  if (!window.showDirectoryPicker)
    throw new Error("当前浏览器不支持文件夹访问，请使用最新版 Chrome 或 Edge");

  const previousHandle = rootHandle;
  const previousState = connectionState;
  const handle = await window.showDirectoryPicker({
    id: "physics-workbench-share",
    mode: "readwrite",
  });
  if (!(await requestWritePermission(handle))) {
    rootHandle = previousHandle;
    connectionState = previousState;
    updateConnectionUI(
      previousState === "connected"
        ? "仍连接原网盘：" + previousHandle.name
        : "未获得网盘读写权限",
      previousState === "connected",
    );
    toast("未获得网盘读写权限，请重新选择并允许访问");
    return;
  }

  rootHandle = handle;
  connectionState = "connecting";
  updateConnectionUI("正在初始化共享目录…", false);
  try {
    await initialiseShare();
    await saveDirectoryHandle(handle);
    connectionState = "connected";
    updateConnectionUI("已连接：" + handle.name, true);
    toast("网盘连接成功，已记住本次目录");
  } catch (e) {
    rootHandle = previousHandle;
    connectionState = previousState;
    updateConnectionUI(
      previousState === "connected"
        ? "仍连接原网盘：" + previousHandle.name
        : "初始化失败，请检查目录权限或重新选择",
      previousState === "connected",
    );
    throw e;
  }
}
async function connectShare() {
  try {
    // 已连接状态下，按钮明确执行“更换网盘”；失败/失效状态下允许重新选择。
    if (
      !rootHandle ||
      connectionState === "connected" ||
      connectionState === "needs-reselect"
    ) {
      await chooseShareDirectory();
      return;
    }

    if (rootHandle) {
      const ok = await requestWritePermission(rootHandle);
      if (!ok) {
        connectionState = "needs-reselect";
        updateConnectionUI("上次网盘授权未恢复，可重新选择网盘", false);
        toast("恢复授权失败。再次点击“重新选择网盘”可更换目录");
        return;
      }
      try {
        await initialiseShare();
        connectionState = "connected";
        updateConnectionUI("已连接：" + rootHandle.name, true);
        toast("已恢复上次网盘连接");
      } catch (e) {
        console.error("恢复上次网盘失败", e);
        connectionState = "needs-reselect";
        updateConnectionUI("上次目录无法访问，请重新选择网盘", false);
        toast("上次网盘无法访问，请再次点击按钮重新选择目录");
      }
    }
  } catch (e) {
    if (e.name === "AbortError") return;
    console.error(e);
    toast("连接失败：" + (e.message || e));
    if (rootHandle && connectionState !== "connected")
      connectionState = "needs-reselect";
    updateConnectionUI("连接失败，请重试", false);
  }
}
async function tryRestoreShare() {
  try {
    const handle = await loadDirectoryHandle();
    if (!handle) {
      rootHandle = null;
      connectionState = "none";
      updateConnectionUI("尚未连接网盘", false);
      return;
    }
    rootHandle = handle;
    const state = await permissionState(handle);
    if (state === "granted") {
      try {
        await initialiseShare();
        connectionState = "connected";
        updateConnectionUI("已自动连接：" + handle.name, true);
      } catch (e) {
        console.warn("上次目录句柄已保存，但共享目录当前不可用", e);
        connectionState = "needs-reselect";
        updateConnectionUI("上次目录无法访问，请重新选择网盘", false);
      }
    } else {
      connectionState = "needs-permission";
      updateConnectionUI("上次网盘已记住，点击恢复授权", false);
    }
  } catch (e) {
    console.warn("恢复网盘连接失败", e);
    connectionState = rootHandle ? "needs-reselect" : "none";
    updateConnectionUI("需要重新连接网盘", false);
  }
}
async function ensureDir(parent, parts) {
  let current = parent;
  for (const part of parts)
    current = await current.getDirectoryHandle(part, { create: true });
  return current;
}
async function getDirByPath(parts, create = false) {
  return getDirByPathFrom(rootHandle, parts, create);
}
async function getDirByPathFrom(baseHandle, parts, create = false) {
  let current = baseHandle;
  for (const part of parts)
    current = await current.getDirectoryHandle(part, { create });
  return current;
}
async function writeTextFile(dirHandle, name, text) {
  const fh = await dirHandle.getFileHandle(name, { create: true });
  const writable = await fh.createWritable();
  try {
    await writable.write(text);
    await writable.close();
  } catch (err) {
    try {
      await writable.abort();
    } catch (_) {
      /* 流可能已关闭 */
    }
    throw err;
  }
}
async function initialiseShare() {
  await ensureDir(rootHandle, [PLATFORM_DIR, RESOURCE_DIR]);
  await ensureDir(rootHandle, [PLATFORM_DIR, FILE_DIR]);
  await ensureDir(rootHandle, [PLATFORM_DIR, "recycle"]);
  await refreshPublicIndex(false);
  await refreshTrashIndex(rootHandle);
}
async function refreshPublicIndex(showToast = true) {
  if (!rootHandle) throw new Error("尚未连接网盘");
  const dir = await getDirByPath([PLATFORM_DIR, RESOURCE_DIR], true);
  const records = [];
  let corrupt = 0;
  for await (const entry of dir.values()) {
    if (entry.kind !== "file" || !entry.name.toLowerCase().endsWith(".json"))
      continue;
    try {
      const file = await entry.getFile();
      const data = JSON.parse(await file.text());
      if (
        data &&
        data.id &&
        data.sectionId &&
        data.cat &&
        data.name &&
        Array.isArray(data.relativePath)
      )
        // 兼容旧版按章节顺序生成的 ID：只在内存中归一化，不改动原文件路径。
        records.push({
          ...data,
          sectionId: normalizeSectionId(data.sectionId),
          sectionIds:
            Array.isArray(data.sectionIds) && data.sectionIds.length
              ? data.sectionIds
                  .map(normalizeSectionId)
                  .filter((id) => id === EXAM_COLLECTION_ID || !!SEC_MAP[id])
              : [normalizeSectionId(data.sectionId)],
        });
    } catch (err) {
      corrupt++;
      console.warn("跳过无法读取的索引文件：" + entry.name, err);
    }
  }
  const deduped = new Map();
  for (const rec of records) {
    const prev = deduped.get(rec.id);
    if (!prev || (rec.addedAt || 0) >= (prev.addedAt || 0)) {
      deduped.set(rec.id, rec);
    }
  }
  fileMeta = Array.from(deduped.values());
  corruptedIndexCount = corrupt;
  renderAll();
  if (showToast)
    toast(
      `公共索引已刷新：${records.length} 个资源${corrupt ? `；${corrupt} 个索引损坏，请检查控制台` : ""}`,
    );
  return records.length;
}
async function refreshTrashIndex(baseHandle = rootHandle) {
  trashRecords = [];
  if (!baseHandle) return trashRecords;
  const trashDir = await getDirByPathFrom(
    baseHandle,
    [PLATFORM_DIR, "recycle"],
    true,
  );
  for await (const entry of trashDir.values()) {
    if (entry.kind !== "file" || !entry.name.endsWith(".json")) continue;
    try {
      const data = JSON.parse(await (await entry.getFile()).text());
      if (data?.record?.id && Array.isArray(data.record.relativePath))
        trashRecords.push(data);
    } catch (e) {
      console.warn("回收站记录损坏：", entry.name, e);
    }
  }
  return trashRecords;
}
async function moveFileBetweenDirs(root, fromPath, toPath) {
  const fromDir = await getDirByPathFrom(root, fromPath.slice(0, -1), false);
  const sourceHandle = await fromDir.getFileHandle(fromPath.at(-1));
  const toDir = await ensureDir(root, toPath.slice(0, -1));
  const file = await sourceHandle.getFile();
  const target = await toDir.getFileHandle(toPath.at(-1), { create: true });
  const writable = await target.createWritable();
  try {
    await writable.write(file);
    await writable.close();
  } catch (e) {
    try {
      await writable.abort();
    } catch (_) {}
    throw e;
  }
  await fromDir.removeEntry(fromPath.at(-1));
}
function showProgress(title, current, total, detail = "") {
  let panel = document.getElementById("taskProgress");
  if (!panel) {
    panel = document.createElement("div");
    panel.id = "taskProgress";
    panel.className = "task-progress";
    document.body.appendChild(panel);
  }
  const pct = total ? Math.round((current / total) * 100) : 0;
  panel.innerHTML = `<b>${escapeHtml(title)}</b><div class="task-track"><i style="width:${pct}%"></i></div><small>${current}/${total} · ${escapeHtml(detail)}</small>`;
  panel.hidden = false;
}
function escapeHtml(value) {
  return String(value).replace(
    /[&<>"']/g,
    (ch) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        ch
      ],
  );
}
function setBatchMode(enabled) {
  batchMode = enabled;
  selectedResourceIds.clear();
  document.body.classList.toggle("batch-mode", enabled);
  $("btnBatch").textContent = enabled ? "完成选择" : "批量管理";
  document.querySelectorAll(".file-select").forEach((el) => {
    el.checked = false;
    el.disabled = !enabled;
  });
  renderMain();
  if (enabled) {
    updateBatchBar();
    toast("勾选资源后可批量移入回收站或关联章节");
  } else updateBatchBar();
}
async function batchDeleteSelected() {
  const records = fileMeta.filter((r) => selectedResourceIds.has(r.id));
  if (!records.length) {
    toast("请先勾选资源");
    return;
  }
  if (
    !(await askConfirm(
      "批量移入回收站",
      "继续",
      `将 ${records.length} 个资源移入回收站，可稍后恢复。`,
      true,
    ))
  )
    return;
  await ensureConnectedForWrite();
  const operationRoot = rootHandle;
  let ok = 0;
  for (const rec of records) {
    try {
      await trashOneRecord(rec, operationRoot);
      ok++;
    } catch (e) {
      console.error("移入回收站失败", rec, e);
    }
  }
  selectedResourceIds.clear();
  await refreshPublicIndex(false);
  await refreshTrashIndex(operationRoot);
  renderAll();
  toast(`已移入回收站 ${ok}/${records.length} 个资源`);
}
async function trashOneRecord(rec, operationRoot = rootHandle) {
  const safePath = validateResourceRecord(rec);
  const trashDir = await getDirByPathFrom(
    operationRoot,
    [PLATFORM_DIR, "recycle"],
    true,
  );
  const trashName = `${rec.id}__${safeFileName(rec.name)}`;
  const trashPath = [PLATFORM_DIR, "recycle", trashName];
  await moveFileBetweenDirs(operationRoot, safePath, trashPath);
  try {
    await writeTextFile(
      trashDir,
      `${rec.id}.json`,
      JSON.stringify(
        { record: rec, trashPath, deletedAt: Date.now() },
        null,
        2,
      ),
    );
  } catch (e) {
    // 索引写入失败时尽力把真实文件放回原位，避免孤儿文件。
    try {
      await moveFileBetweenDirs(operationRoot, trashPath, safePath);
    } catch (rollback) {
      console.error("回收站回滚失败", rollback);
    }
    throw e;
  }
  const indexDir = await getDirByPathFrom(
    operationRoot,
    [PLATFORM_DIR, RESOURCE_DIR],
    false,
  );
  await indexDir.removeEntry(`${rec.id}.json`).catch((e) => {
    if (e.name !== "NotFoundError") throw e;
  });
}
function validateTrashEntry(item) {
  if (!item || !item.record) throw new Error("回收站记录无效");
  validateResourceRecord(item.record);
  const path = item.trashPath;
  if (
    !Array.isArray(path) ||
    path.length !== 3 ||
    path[0] !== PLATFORM_DIR ||
    path[1] !== "recycle" ||
    typeof path[2] !== "string" ||
    !path[2] ||
    /[\\/]/.test(path[2]) ||
    !path[2].startsWith(item.record.id + "__")
  ) {
    throw new Error("回收站文件路径无效，已阻止操作");
  }
  return path;
}
function openAssociationEditor(rec) {
  const body = $("modalBody");
  body.replaceChildren();
  const title = document.createElement("p");
  title.textContent = `选择「${rec.name}」所属的教材小节（可多选）：`;
  body.appendChild(title);
  const current = new Set(
    (Array.isArray(rec.sectionIds) ? rec.sectionIds : [rec.sectionId]).filter(
      (id) => id !== EXAM_COLLECTION_ID,
    ),
  );
  const wrap = document.createElement("div");
  wrap.className = "association-list";
  ALL_SECTIONS.forEach((sec) => {
    const label = document.createElement("label");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = sec.id;
    cb.checked = current.has(sec.id);
    label.append(
      cb,
      document.createTextNode(`${sec.mName} › ${sec.cTitle} › ${sec.title}`),
    );
    wrap.appendChild(label);
  });
  body.appendChild(wrap);
  const save = document.createElement("button");
  save.className = "btn-top association-save";
  save.textContent = "保存关联";
  save.onclick = async () => {
    const ids = [...wrap.querySelectorAll("input:checked")].map((x) => x.value);
    if (!ids.length) {
      toast("至少保留一个教材小节");
      return;
    }
    try {
      await ensureConnectedForWrite();
      const root = rootHandle;
      const primaryId =
        rec.sectionId === EXAM_COLLECTION_ID ? EXAM_COLLECTION_ID : ids[0];
      const updated = {
        ...rec,
        sectionId: primaryId,
        sectionIds:
          rec.sectionId === EXAM_COLLECTION_ID
            ? [EXAM_COLLECTION_ID, ...ids]
            : ids,
      };
      const dir = await getDirByPathFrom(
        root,
        [PLATFORM_DIR, RESOURCE_DIR],
        false,
      );
      await writeTextFile(
        dir,
        `${rec.id}.json`,
        JSON.stringify(updated, null, 2),
      );
      fileMeta = fileMeta.map((x) => (x.id === rec.id ? updated : x));
      closeModal();
      renderAll();
      toast("章节关联已更新");
    } catch (e) {
      toast("保存关联失败：" + e.message);
    }
  };
  body.appendChild(save);
  $("modalTitle").textContent = "多章节关联";
  $("modal").classList.add("show");
}
async function openTrash() {
  if (!rootHandle || connectionState !== "connected") {
    toast("请先连接网盘");
    return;
  }
  await refreshTrashIndex();
  const body = $("modalBody");
  body.replaceChildren();
  if (!trashRecords.length) {
    body.textContent = "回收站为空。";
  } else
    trashRecords
      .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0))
      .forEach((item) => {
        const row = document.createElement("div");
        row.className = "trash-row";
        const info = document.createElement("span");
        info.textContent = `${item.record.name} · ${fmtTime(item.deletedAt)}`;
        const restore = document.createElement("button");
        restore.className = "btn-top";
        restore.textContent = "恢复";
        restore.onclick = async () => {
          try {
            await ensureConnectedForWrite();
            const root = rootHandle;
            const trashPath = validateTrashEntry(item);
            const record = item.record;
            const dest = record.relativePath;
            // 不覆盖同名目标：原始 UUID 文件名冲突时停止并提示。
            const destDir = await ensureDir(root, dest.slice(0, -1));
            try {
              await destDir.getFileHandle(dest.at(-1));
              throw new Error("原位置已存在同名文件，请先处理冲突");
            } catch (e) {
              if (e.message.includes("同名")) throw e;
              if (e.name !== "NotFoundError") throw e;
            }
            await moveFileBetweenDirs(root, trashPath, dest);
            const idx = await getDirByPathFrom(
              root,
              [PLATFORM_DIR, RESOURCE_DIR],
              true,
            );
            await writeTextFile(
              idx,
              `${record.id}.json`,
              JSON.stringify(record, null, 2),
            );
            const tr = await getDirByPathFrom(
              root,
              [PLATFORM_DIR, "recycle"],
              false,
            );
            await tr.removeEntry(`${record.id}.json`);
            await refreshPublicIndex(false);
            await refreshTrashIndex();
            renderAll();
            openTrash();
            toast("资源已恢复");
          } catch (e) {
            toast("恢复失败：" + e.message);
          }
        };
        const remove = document.createElement("button");
        remove.className = "btn-top danger-btn";
        remove.textContent = "永久删除";
        remove.onclick = async () => {
          if (
            !(await askConfirm(
              "永久删除",
              "删除",
              `「${item.record.name}」将无法恢复。`,
              true,
            ))
          )
            return;
          try {
            await ensureConnectedForWrite();
            const root = rootHandle;
            const trashPath = validateTrashEntry(item);
            const d = await getDirByPathFrom(
              root,
              trashPath.slice(0, -1),
              false,
            );
            await d.removeEntry(trashPath.at(-1));
            const tr = await getDirByPathFrom(
              root,
              [PLATFORM_DIR, "recycle"],
              false,
            );
            await tr.removeEntry(`${item.record.id}.json`);
            await refreshTrashIndex();
            openTrash();
            toast("已永久删除");
          } catch (e) {
            toast("删除失败：" + e.message);
          }
        };
        row.append(info, restore, remove);
        body.appendChild(row);
      });
  $("modalTitle").textContent = `回收站（${trashRecords.length}）`;
  $("modal").classList.add("show");
}

function safeFileName(name) {
  const cleaned = String(name)
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/[. ]+$/, "")
    .trim();
  return (cleaned || "未命名文件").slice(0, 150);
}
function makeId() {
  return crypto.randomUUID
    ? crypto.randomUUID()
    : Date.now().toString(36) + "_" + Math.random().toString(36).slice(2);
}
function validateResourceRecord(record) {
  if (!record || typeof record !== "object" || typeof record.id !== "string")
    throw new Error("资源记录无效");
  const path = record.relativePath;
  if (
    !Array.isArray(path) ||
    path.length !== 5 ||
    path.some(
      (x) =>
        typeof x !== "string" ||
        !x ||
        x === "." ||
        x === ".." ||
        /[\\/]/.test(x),
    )
  )
    throw new Error("资源路径不符合平台目录规范，已阻止访问");
  if (path[0] !== PLATFORM_DIR || path[1] !== FILE_DIR)
    throw new Error("资源路径超出平台文件目录，已阻止访问");
  const sid = normalizeSectionId(path[2]);
  if (!(sid === EXAM_COLLECTION_ID || SEC_MAP[sid]))
    throw new Error("资源所属章节无效");
  if (
    !(
      CATS.some((x) => x.key === path[3]) ||
      EXAM_CATS.some((x) => x.key === path[3])
    )
  )
    throw new Error("资源类别无效");
  if (!path[4].startsWith(record.id + "__"))
    throw new Error("文件名与资源 ID 不匹配");
  return path;
}
async function resolveFileHandle(record, baseHandle = rootHandle) {
  if (!baseHandle) throw new Error("请先连接学校网盘");
  const path = validateResourceRecord(record);
  const dir = await getDirByPathFrom(baseHandle, path.slice(0, -1), false);
  return dir.getFileHandle(path.at(-1));
}

function pathKey(parts) {
  return JSON.stringify(parts.map((part) => String(part)));
}
async function collectFilesRecursive(dirHandle, prefix = [], output = []) {
  for await (const entry of dirHandle.values()) {
    if (entry.kind === "directory") {
      await collectFilesRecursive(entry, [...prefix, entry.name], output);
    } else if (entry.kind === "file") {
      output.push({ relativePath: [...prefix, entry.name], handle: entry });
    }
  }
  return output;
}
function inferRecordFromPath(relativePath, file) {
  // 当前平台上传结构固定为：files/<sectionId>/<category>/<uuid>__<原文件名>
  if (relativePath.length !== 3) return null;
  const [storedSectionId, cat, storedName] = relativePath;
  const sectionId = normalizeSectionId(storedSectionId);
  const validSection = sectionId === EXAM_COLLECTION_ID || !!SEC_MAP[sectionId];
  const validCategory =
    CATS.some((item) => item.key === cat) ||
    EXAM_CATS.some((item) => item.key === cat);
  if (!validSection || !validCategory) return null;

  const separator = storedName.indexOf("__");
  const storedId = separator > 0 ? storedName.slice(0, separator) : makeId();
  const originalName =
    separator > 0 ? storedName.slice(separator + 2) : storedName;
  return {
    id: storedId,
    key: storedId,
    sectionId,
    cat,
    name: originalName || storedName,
    size: file.size,
    type: file.type || "application/octet-stream",
    addedAt: file.lastModified || Date.now(),
    relativePath: [PLATFORM_DIR, FILE_DIR, ...relativePath],
  };
}
const IGNORED_SYSTEM_FILES = new Set(["thumbs.db", "desktop.ini", ".ds_store"]);

function isIgnoredSystemFile(relativePath) {
  const name = String(relativePath.at(-1) || "").toLowerCase();
  if (IGNORED_SYSTEM_FILES.has(name)) return true;
  if (
    name.startsWith("~$") ||
    name.endsWith(".tmp") ||
    name.endsWith(".crdownload")
  ) {
    return true;
  }
  return false;
}
async function checkAndRepairIndex() {
  if (!rootHandle || connectionState !== "connected") {
    toast("请先连接或恢复网盘");
    return;
  }
  try {
    await ensureConnectedForWrite();
    await refreshPublicIndex(false);
    const filesRoot = await getDirByPath([PLATFORM_DIR, FILE_DIR], false);
    const actualFiles = await collectFilesRecursive(filesRoot);
    const actualPathSet = new Set(
      actualFiles.map((f) => pathKey(f.relativePath)),
    );
    const indexedPathSet = new Set(
      fileMeta
        .filter(
          (record) =>
            Array.isArray(record.relativePath) &&
            record.relativePath.length >= 3,
        )
        .map((record) => pathKey(record.relativePath.slice(2))),
    );
    const missingRecords = fileMeta.filter(
      (record) =>
        !Array.isArray(record.relativePath) ||
        !actualPathSet.has(pathKey(record.relativePath.slice(2))),
    );
    const unindexedFiles = actualFiles.filter(
      (file) => !indexedPathSet.has(pathKey(file.relativePath)),
    );
    const recoverable = [];
    const unsupported = [];

    for (const item of unindexedFiles) {
      if (isIgnoredSystemFile(item.relativePath)) continue;
      try {
        const file = await item.handle.getFile();
        const record = inferRecordFromPath(item.relativePath, file);
        if (
          record &&
          (!fileMeta.some((existing) => existing.id === record.id) ||
            missingRecords.some((missing) => missing.id === record.id))
        ) {
          recoverable.push(record);
        } else {
          unsupported.push(item.relativePath.join("/"));
        }
      } catch (e) {
        unsupported.push(item.relativePath.join("/") + "（无法读取）");
      }
    }

    if (
      !missingRecords.length &&
      !recoverable.length &&
      !unsupported.length &&
      !corruptedIndexCount
    ) {
      toast(`索引检查完成：${fileMeta.length} 条记录全部正常`);
      return;
    }

    const previewUnsupported = unsupported.slice(0, 5).map((p) => `  - ${p}`);
    if (unsupported.length > 5) {
      previewUnsupported.push(`  - ...还有 ${unsupported.length - 5} 项`);
    }
    const summary = [
      `已登记但实际文件不存在：${missingRecords.length} 条`,
      `实际文件存在但缺少索引：${unindexedFiles.length} 个（其中可自动补建 ${recoverable.length} 个）`,
      `无法自动识别的文件：${unsupported.length} 个`,
      `损坏或无法解析的索引 JSON：${corruptedIndexCount} 个（保留原文件，需人工处理）`,
      ...previewUnsupported,
      "确认修复后，将删除指向不存在文件的索引，并为可识别文件补建索引；不会删除任何实际教学文件。",
    ].join("\n");

    const ok = await askConfirm("公共索引检查结果", "修复索引", summary, false);
    if (!ok) {
      toast("已取消索引修复，没有修改网盘内容");
      return;
    }

    const indexDir = await getDirByPathFrom(
      operationRoot,
      [PLATFORM_DIR, RESOURCE_DIR],
      true,
    );
    let repaired = 0;
    let failed = 0;
    for (const record of recoverable) {
      try {
        await writeTextFile(
          indexDir,
          `${record.id}.json`,
          JSON.stringify(record, null, 2),
        );
        repaired++;
      } catch (e) {
        failed++;
        console.error("补建索引失败", record, e);
      }
    }
    for (const record of missingRecords) {
      try {
        await indexDir.removeEntry(`${record.id || record.key}.json`);
        repaired++;
      } catch (e) {
        failed++;
        console.error("清理失效索引失败", record, e);
      }
    }
    await refreshPublicIndex(false);
    renderAll();
    toast(
      `索引修复完成：处理 ${repaired} 项，失败 ${failed} 项；另有 ${unsupported.length} 项需人工检查`,
    );
    if (unsupported.length)
      console.warn("无法自动识别的无索引文件：", unsupported);
  } catch (e) {
    console.error("索引检查失败", e);
    toast("索引检查失败：" + (e.message || e));
  }
}

/* ==================== 全局状态 ==================== */
let curModId = "bx1";
let curSecId = secId("bx1", 0, 0);
let openChapters = new Set(); // 已展开的章 key："mId:ci"
let searchQ = "";
function expandAllCurrentModule() {
  CURRICULUM.find((m) => m.id === curModId).chapters.forEach((_, ci) =>
    openChapters.add(curModId + ":" + ci),
  );
}

/* ==================== 工具 ==================== */
const $ = (id) => document.getElementById(id);
function fmtSize(n) {
  if (n < 1024) return n + " B";
  if (n < 1048576) return (n / 1024).toFixed(1) + " KB";
  return (n / 1048576).toFixed(1) + " MB";
}
function fmtTime(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
function extOf(name) {
  const i = name.lastIndexOf(".");
  return i < 0
    ? "FILE"
    : name
        .slice(i + 1)
        .toUpperCase()
        .slice(0, 4);
}
function toast(msg) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove("show"), 2200);
}
function cloneTemplate(id) {
  const template = $("templateHost")?.querySelector(`#${id}`);
  if (!template) throw new Error(`缺少界面模板：${id}`);
  return template.content.cloneNode(true);
}
function templateElement(id) {
  const fragment = cloneTemplate(id);
  const element = fragment.firstElementChild;
  if (!element) throw new Error(`界面模板没有根元素：${id}`);
  return element;
}
function appendSiteFooter(target) {
  target.appendChild(templateElement("tpl-site-footer"));
}
function svg(iconName, cls = "") {
  const icon = templateElement(`tpl-icon-${iconName}`);
  if (cls) icon.classList.add(cls);
  return icon;
}
function loadTemplates() {
  // 所有动态界面模板直接放在 index.html 的隐藏 templateHost 中，
  // 不再通过 fetch 请求 templates.html，避免额外网络请求和路径问题。
  const templateHost = $("templateHost");
  if (!templateHost) throw new Error("缺少模板容器：templateHost");

  const requiredTemplates = [
    "tpl-site-footer",
    "tpl-mod-card",
    "tpl-section-main",
    "tpl-exam-main",
  ];
  const missing = requiredTemplates.filter(
    (id) => !templateHost.querySelector(`#${id}`),
  );
  if (missing.length) {
    throw new Error(`index.html 缺少界面模板：${missing.join(", ")}`);
  }

  const welcomeShell = document.querySelector(".welcome-shell");
  if (welcomeShell && !welcomeShell.querySelector(":scope > .site-footer")) {
    appendSiteFooter(welcomeShell);
  }
}

function askConfirm(title, yesText, msg, danger) {
  return new Promise((res) => {
    $("confirmTitle").textContent = title;
    $("confirmMsg").textContent = msg;
    const yes = $("confirmYes");
    yes.textContent = yesText || "确定";
    yes.className = "cbtn " + (danger ? "danger" : "primary");
    $("confirmMask").classList.add("show");
    const done = (v) => {
      if ($("confirmMask")._done !== done) return;
      $("confirmMask")._done = null;
      $("confirmMask").classList.remove("show");
      yes.onclick = null;
      $("confirmNo").onclick = null;
      $("confirmMask").onclick = null;
      res(v);
    };
    $("confirmMask")._done = done;
    yes.onclick = () => done(true);
    $("confirmNo").onclick = () => done(false);
    $("confirmMask").onclick = (e) => {
      if (e.target === $("confirmMask")) done(false);
    };
  });
}

/* ==================== 渲染：模块卡片 ==================== */
function renderModGrid() {
  const grid = $("modGrid");
  grid.replaceChildren();
  CURRICULUM.forEach((m) => {
    const card = templateElement("tpl-mod-card");
    const count = m.chapters.reduce((a, c) => a + c.sections.length, 0);
    card.classList.toggle("active", m.id === curModId);
    card.style.setProperty("--mc", m.color);
    card.dataset.m = m.id;
    card.querySelector(".mname").appendChild(document.createTextNode(m.name));
    card.querySelector('[data-field="chapterCount"]').textContent =
      m.chapters.length;
    card.querySelector('[data-field="sectionCount"]').textContent = count;
    card.onclick = () => {
      flushText();
      curModId = m.id;
      openChapters = new Set();
      expandAllCurrentModule();
      curSecId = secId(curModId, 0, 0);
      renderModGrid();
      renderTOC();
      renderMain();
    };
    grid.appendChild(card);
  });
}
/* ==================== 渲染：目录树 / 搜索结果 ==================== */
function renderTOC() {
  if (searchQ.trim()) {
    renderSearch();
    return;
  }
  const m = CURRICULUM.find((x) => x.id === curModId);
  $("tocHeadTitle").textContent = m.name + " · 章节目录";
  const toc = $("toc");
  toc.replaceChildren();
  const list = templateElement("tpl-toc-list");

  m.chapters.forEach((chapter, ci) => {
    const key = m.id + ":" + ci;
    const isOpen = openChapters.has(key);
    const chapterNode = templateElement("tpl-chapter");
    const head = chapterNode.querySelector(".ch-head");
    const sections = chapterNode.querySelector(".sections");
    head.classList.toggle("open", isOpen);
    head.dataset.ch = key;
    head.prepend(svg("chevron", "arrow"));
    chapterNode.querySelector('[data-field="title"]').textContent =
      chapter.title;
    chapterNode.querySelector('[data-field="count"]').textContent =
      `${chapter.sections.length}节`;
    sections.classList.toggle("open", isOpen);

    chapter.sections.forEach((sectionTitle, si) => {
      const sid = secId(m.id, ci, si);
      const fc = fileCountOf(sid);
      const note = hasNoteOf(sid);
      const item = templateElement("tpl-section-item");
      item.classList.toggle("active", sid === curSecId);
      item.dataset.sid = sid;
      item.querySelector('[data-field="title"]').textContent = sectionTitle;
      const badges = item.querySelector(".sec-badges");
      if (fc) {
        const badge = templateElement("tpl-mini-badge");
        badge.classList.add("has");
        badge.title = `${fc} 个文件`;
        badge.textContent = fc;
        badges.appendChild(badge);
      }
      if (note) {
        const badge = templateElement("tpl-mini-badge");
        badge.classList.add("note");
        badge.title = "已填写易错点或反思";
        badge.textContent = "✎";
        badges.appendChild(badge);
      }
      item.onclick = () => selectSection(sid);
      sections.appendChild(item);
    });

    head.onclick = () => {
      if (openChapters.has(key)) openChapters.delete(key);
      else openChapters.add(key);
      renderTOC();
    };
    list.appendChild(chapterNode);
  });

  const examEntry = templateElement("tpl-exam-entry");
  examEntry.classList.toggle("active", curSecId === EXAM_COLLECTION_ID);
  examEntry.prepend(svg(EXAM_ICON));
  const examCount = examFileCount();
  const countField = examEntry.querySelector('[data-field="count"]');
  if (examCount) {
    countField.className = "mini-badge has";
    countField.title = `${examCount} 份试卷`;
    countField.textContent = examCount;
  } else {
    countField.remove();
  }
  examEntry.onclick = selectExamCollection;
  list.appendChild(examEntry);
  toc.appendChild(list);
  updateFooterStat();
}
function selectExamCollection() {
  flushText();
  curSecId = EXAM_COLLECTION_ID;
  renderModGrid();
  renderTOC();
  renderMain();
  $("main").scrollTop = 0;
}
function renderSearch() {
  const q = searchQ.trim().toLowerCase();
  const hits = ALL_SECTIONS.filter((section) =>
    (section.title + section.cTitle + section.mName).toLowerCase().includes(q),
  );
  const fileHits = fileMeta
    .filter((file) => {
      const primaryId =
        Array.isArray(file.sectionIds) && file.sectionIds.length
          ? file.sectionIds[0]
          : file.sectionId;
      const section = SEC_MAP[normalizeSectionId(primaryId)];
      const ids =
        Array.isArray(file.sectionIds) && file.sectionIds.length
          ? file.sectionIds
          : [file.sectionId];
      const sectionText = ids
        .map((id) => {
          const sec = SEC_MAP[normalizeSectionId(id)];
          return sec ? `${sec.mName} ${sec.cTitle} ${sec.title}` : "试卷合集";
        })
        .join(" ");
      return `${file.name} ${file.cat} ${sectionText} ${file.type || ""}`
        .toLowerCase()
        .includes(q);
    })
    .slice(0, 100);
  $("tocHeadTitle").textContent =
    `搜索结果（${hits.length} 个章节 · ${fileHits.length} 个资源）`;
  const toc = $("toc");
  toc.replaceChildren();
  if (!hits.length && !fileHits.length) {
    toc.appendChild(templateElement("tpl-search-empty"));
    return;
  }
  if (hits.length) {
    const heading = document.createElement("div");
    heading.className = "search-group-title";
    heading.textContent = "教材章节";
    toc.appendChild(heading);
    hits.forEach((section) => {
      const item = templateElement("tpl-search-item");
      item.dataset.sid = section.id;
      item.querySelector('[data-field="path"]').textContent =
        `${section.mName} › ${section.cTitle}`;
      item.querySelector('[data-field="title"]').textContent = section.title;
      item.onclick = () => {
        curModId = section.mId;
        openChapters = new Set();
        expandAllCurrentModule();
        selectSection(section.id);
        renderModGrid();
      };
      toc.appendChild(item);
    });
  }
  if (fileHits.length) {
    const heading = document.createElement("div");
    heading.className = "search-group-title";
    heading.textContent = `共享资源（最多显示100条）`;
    toc.appendChild(heading);
    fileHits.forEach((file) => {
      const item = templateElement("tpl-search-item");
      const primaryId =
        Array.isArray(file.sectionIds) && file.sectionIds.length
          ? file.sectionIds[0]
          : file.sectionId;
      const section = SEC_MAP[normalizeSectionId(primaryId)];
      item.querySelector('[data-field="path"]').textContent =
        `${section ? `${section.mName} › ${section.cTitle} › ${section.title}` : "试卷合集"} · ${file.cat}`;
      item.querySelector('[data-field="title"]').textContent = file.name;
      item.onclick = () => {
        if (section) {
          curModId = section.mId;
          selectSection(section.id);
          renderModGrid();
        } else {
          curSecId = EXAM_COLLECTION_ID;
          renderMain();
        }
        handleFileAct("preview", file.id);
      };
      toc.appendChild(item);
    });
  }
}

function updateFooterStat() {
  const filled = ALL_SECTIONS.filter(
    (s) => fileCountOf(s.id) || hasNoteOf(s.id),
  ).length;
  $("footerStat").textContent =
    `共 ${ALL_SECTIONS.length} 节 · 已积累资料 ${filled} 节 · 文件 ${fileMeta.length} 个${examFileCount() ? ` · 试卷 ${examFileCount()} 份` : ""}`;
}
function selectSection(sid) {
  // 先保存当前正在编辑的文本
  flushText();
  curSecId = sid;
  const s = SEC_MAP[sid];
  curModId = s.mId;
  openChapters.add(curModId + ":" + s.cIdx);
  renderModGrid();
  renderTOC();
  renderMain();
  $("main").scrollTop = 0;
}

/* ==================== 渲染：主工作区 ==================== */
let textTimer = null;
function flushText() {
  const m = $("mistakesArea"),
    r = $("reflectionArea");
  if (!m || !r) return;
  const sid = curSecId,
    old = getText(sid);
  if (old.mistakes !== m.value || old.reflection !== r.value) {
    setText(sid, { ...old, mistakes: m.value, reflection: r.value });
    renderTOC();
    updateFooterStat();
  }
}
function scheduleTextSave() {
  const st = $("saveState");
  if (st) {
    st.className = "save-state";
    st.textContent = "保存中…";
  }
  clearTimeout(textTimer);
  textTimer = setTimeout(() => {
    flushText();
    const st2 = $("saveState");
    if (st2) {
      st2.className = "save-state saved";
      st2.textContent = "✓ 已自动保存 " + fmtTime(Date.now());
    }
  }, 450);
}
function renderMain() {
  if (curSecId === EXAM_COLLECTION_ID) {
    renderExamCollection();
    return;
  }
  const section = SEC_MAP[curSecId];
  const fc = fileCountOf(section.id);
  const notes = hasNoteOf(section.id);
  const totalDim = CATS.length + 2;
  let done = 0;
  CATS.forEach((category) => {
    if (filesOf(section.id, category.key).length) done++;
  });
  const textRecord = getText(section.id);
  if (textRecord.mistakes && textRecord.mistakes.trim()) done++;
  if (textRecord.reflection && textRecord.reflection.trim()) done++;
  const pct = Math.round((done / totalDim) * 100);

  const main = $("main");
  main.replaceChildren(cloneTemplate("tpl-section-main"));
  const field = (name) => main.querySelector(`[data-field="${name}"]`);
  field("module").textContent = section.mName;
  field("chapter").textContent = section.cTitle;
  field("section").textContent = section.title;
  field("moduleTag").textContent = section.mName;
  field("moduleTag").before(document.createTextNode(section.title));
  field("moduleTag").style.setProperty("--mc", section.color);
  field("progressRing").setAttribute("stroke", section.color);
  field("progressRing").setAttribute(
    "stroke-dasharray",
    `${((pct / 100) * 100.53).toFixed(1)} 100.53`,
  );
  field("progressText").setAttribute("fill", section.color);
  field("progressText").textContent = `${pct}%`;
  field("progressSummary").textContent =
    `${done}/${totalDim} 项已填充 · ${fc} 个文件${notes ? " · 有教学记录" : ""}`;

  const cards = main.querySelector('[data-slot="cards"]');
  CATS.forEach((category) =>
    cards.appendChild(createUploadCard(section.id, category)),
  );

  $("mistakesArea").value = textRecord.mistakes || "";
  $("reflectionArea").value = textRecord.reflection || "";
  $("mistakesArea").oninput = scheduleTextSave;
  $("reflectionArea").oninput = scheduleTextSave;
  const savedTip = textRecord.updatedAt
    ? "✓ 上次编辑 " + fmtTime(textRecord.updatedAt)
    : "尚未填写";
  $("saveState").textContent = savedTip;
  if (textRecord.updatedAt) $("saveState").className = "save-state saved";
  $("saveState2").textContent = "自动保存在本机浏览器";

  CATS.forEach((category) => bindUpload(section.id, category));
  appendSiteFooter(main);
}

function renderExamCollection() {
  const total = examFileCount();
  const catOf = (mId, scKey) =>
    EXAM_CATS.find((category) => category.key === "exam_" + mId + "_" + scKey);
  const otherCat = EXAM_CATS.find((category) => category.key === "exam_other");
  const main = $("main");
  main.replaceChildren(cloneTemplate("tpl-exam-main"));
  main.querySelector('[data-field="progressText"]').textContent = total;
  main
    .querySelector('[data-field="progressRing"]')
    .setAttribute(
      "stroke-dasharray",
      `${(Math.min(total / 20, 1) * 100.53).toFixed(1)} 100.53`,
    );
  main.querySelector('[data-field="progressSummary"]').textContent =
    `共 ${total} 份试卷 · 六大模块各分三类 + 综合真题`;

  EXAM_MODULES.forEach((module) => {
    const group = cloneTemplate("tpl-exam-group");
    group.querySelector('[data-field="bar"]').style.background = module.color;
    const sectionLabel = group.querySelector(".section-label");
    sectionLabel.insertBefore(
      document.createTextNode(`${module.label} 试卷`),
      sectionLabel.querySelector(".hint"),
    );
    const cards = group.querySelector('[data-slot="cards"]');
    EXAM_SUBCATS.forEach((subcategory) => {
      cards.appendChild(
        createUploadCard(EXAM_COLLECTION_ID, catOf(module.id, subcategory.key)),
      );
    });
    main.appendChild(group);
  });

  const otherGroup = cloneTemplate("tpl-exam-other-group");
  otherGroup.querySelector('[data-field="bar"]').style.background =
    otherCat.color;
  otherGroup
    .querySelector('[data-slot="cards"]')
    .appendChild(createUploadCard(EXAM_COLLECTION_ID, otherCat));
  main.appendChild(otherGroup);
  EXAM_CATS.forEach((category) => bindUpload(EXAM_COLLECTION_ID, category));
  appendSiteFooter(main);
}

function createUploadCard(sid, category) {
  const files = filesOf(sid, category.key);
  const card = templateElement("tpl-upload-card");
  card.style.setProperty("--cc", category.color);
  const iconHolder = card.querySelector('[data-field="icon"]');
  iconHolder.style.background = category.color;
  iconHolder.appendChild(svg(category.icon));
  card.querySelector('[data-field="title"]').textContent = category.label;
  card.querySelector('[data-field="count"]').textContent = `${files.length} 个`;
  const drop = card.querySelector('[data-field="drop"]');
  drop.dataset.cat = category.key;
  drop.prepend(svg("upload"));
  drop.querySelector('[data-field="uploadTitle"]').textContent =
    `+ 上传${category.label}`;
  drop.querySelector('[data-field="uploadHint"]').textContent =
    `${category.hint} · 支持拖拽`;
  const input = card.querySelector('[data-field="input"]');
  input.dataset.input = category.key;
  input.accept = category.accept;
  const list = card.querySelector('[data-slot="files"]');
  if (files.length)
    files.forEach((file) => list.appendChild(createFileRow(file)));
  else list.appendChild(templateElement("tpl-empty-file"));
  return card;
}

function createFileRow(file) {
  const row = templateElement("tpl-file-row");
  row.querySelector('[data-field="extension"]').textContent = extOf(file.name);
  const name = row.querySelector('[data-field="name"]');
  name.textContent = file.name;
  name.title = file.name;
  row.querySelector('[data-field="meta"]').textContent =
    `${fmtSize(file.size)} · ${fmtTime(file.addedAt)}`;
  const select = row.querySelector('[data-field="select"]');
  if (select) {
    select.checked = selectedResourceIds.has(file.id);
    select.disabled = !batchMode;
    select.onchange = () => {
      if (select.checked) selectedResourceIds.add(file.id);
      else selectedResourceIds.delete(file.id);
      updateBatchBar();
    };
  }
  row.querySelectorAll("[data-act]").forEach((button) => {
    button.dataset.key = file.key;
    const action = button.dataset.act;
    if (action === "associate") {
      button.textContent = "↗";
      button.setAttribute("aria-label", "关联其他章节");
      return;
    }
    const iconName =
      action === "preview"
        ? "preview"
        : action === "download"
          ? "download"
          : "delete";
    button.appendChild(svg(iconName));
  });
  return row;
}
function updateBatchBar() {
  let bar = document.getElementById("batchBar");
  if (!batchMode) {
    bar?.remove();
    return;
  }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "batchBar";
    bar.className = "batch-bar";
    document.body.appendChild(bar);
  }
  bar.innerHTML = `<span>已选择 ${selectedResourceIds.size} 个资源</span><button id="batchAssociate">批量关联章节</button><button id="batchDelete">移入回收站</button>`;
  bar.querySelector("#batchDelete").onclick = batchDeleteSelected;
  bar.querySelector("#batchAssociate").onclick = async () => {
    const records = fileMeta.filter((x) => selectedResourceIds.has(x.id));
    if (!records.length) {
      toast("请先勾选资源");
      return;
    }
    const first = records[0];
    openAssociationEditor(first);
    // 将相同勾选结果批量写入其他选中资源，编辑器保存按钮接管提交。
    const save = $("modalBody").querySelector(".association-save");
    save.textContent = `将所选章节应用到 ${records.length} 个资源`;
    const original = save.onclick;
    save.onclick = async () => {
      const ids = [
        ...$("modalBody").querySelectorAll(".association-list input:checked"),
      ].map((x) => x.value);
      if (!ids.length) {
        toast("至少选择一个小节");
        return;
      }
      try {
        await ensureConnectedForWrite();
        const root = rootHandle;
        const dir = await getDirByPathFrom(
          root,
          [PLATFORM_DIR, RESOURCE_DIR],
          false,
        );
        for (const rec of records) {
          const primaryId =
            rec.sectionId === EXAM_COLLECTION_ID ? EXAM_COLLECTION_ID : ids[0];
          const sectionIds =
            rec.sectionId === EXAM_COLLECTION_ID
              ? [EXAM_COLLECTION_ID, ...ids]
              : ids;
          const updated = { ...rec, sectionId: primaryId, sectionIds };
          await writeTextFile(
            dir,
            `${rec.id}.json`,
            JSON.stringify(updated, null, 2),
          );
        }
        fileMeta = fileMeta.map((x) => {
          if (!selectedResourceIds.has(x.id)) return x;
          const primaryId =
            x.sectionId === EXAM_COLLECTION_ID ? EXAM_COLLECTION_ID : ids[0];
          return {
            ...x,
            sectionId: primaryId,
            sectionIds:
              x.sectionId === EXAM_COLLECTION_ID
                ? [EXAM_COLLECTION_ID, ...ids]
                : ids,
          };
        });
        closeModal();
        setBatchMode(false);
        renderAll();
        toast(`已为 ${records.length} 个资源更新章节关联`);
      } catch (e) {
        toast("批量关联失败：" + e.message);
      }
    };
  };
}
function bindUpload(sid, c) {
  const main = $("main");
  const drop = main.querySelector(`.drop[data-cat="${c.key}"]`);
  const input = main.querySelector(`input[data-input="${c.key}"]`);
  if (!drop || !input) return;
  drop.onclick = () => input.click();
  input.onchange = () => {
    if (input.files.length) addFiles(sid, c, input.files);
    input.value = "";
  };
  drop.ondragover = (e) => {
    e.preventDefault();
    drop.classList.add("dragover");
  };
  drop.ondragleave = (e) => {
    e.preventDefault();
    drop.classList.remove("dragover");
  };
  drop.ondrop = (e) => {
    e.preventDefault();
    drop.classList.remove("dragover");
    if (e.dataTransfer.files.length) addFiles(sid, c, e.dataTransfer.files);
  };
}
async function addFiles(sid, c, fileList) {
  if (!rootHandle || connectionState !== "connected") {
    toast("请先点击顶部“连接网盘”或“恢复连接”");
    return;
  }
  const files = Array.from(fileList || []);
  if (!files.length) {
    toast("未检测到可上传的文件（列表为空）");
    return;
  }
  try {
    await ensureConnectedForWrite();
  } catch (e) {
    toast("写入前权限校验失败：" + (e.message || e));
    console.error("ensureConnectedForWrite 失败:", e);
    return;
  }

  if (uploadInProgress) {
    toast("已有上传任务正在进行，请稍后再试");
    return;
  }
  uploadInProgress = true;
  const operationRoot = rootHandle;
  let succeeded = 0;
  const failures = [];
  for (let fileIndex = 0; fileIndex < files.length; fileIndex++) {
    const file = files[fileIndex];
    showProgress("正在上传资源", fileIndex, files.length, file.name);
    const id = makeId();
    const storedName = `${id}__${safeFileName(file.name)}`;
    const relativePath = [PLATFORM_DIR, FILE_DIR, sid, c.key, storedName];
    let step = "创建目标目录";
    let resourceDir = null;
    let indexDir = null;
    let indexWriteStarted = false;
    try {
      resourceDir = await ensureDir(operationRoot, relativePath.slice(0, -1));
      step = "创建文件句柄";
      const fileHandle = await resourceDir.getFileHandle(storedName, {
        create: true,
      });
      step = "创建写入流";
      const writable = await fileHandle.createWritable();
      step = "写入文件内容";
      try {
        await writable.write(file);
        step = "关闭写入流（落盘）";
        await writable.close();
      } catch (writeErr) {
        try {
          await writable.abort();
        } catch (_) {
          /* 写入流可能已经关闭 */
        }
        throw writeErr;
      }

      const record = {
        id,
        key: id,
        sectionId: normalizeSectionId(sid),
        sectionIds: [normalizeSectionId(sid)],
        cat: c.key,
        name: file.name,
        size: file.size,
        type: file.type || "application/octet-stream",
        addedAt: Date.now(),
        relativePath,
      };
      step = "获取索引目录";
      indexDir = await getDirByPathFrom(
        operationRoot,
        [PLATFORM_DIR, RESOURCE_DIR],
        true,
      );
      step = "写入公共索引 JSON";
      indexWriteStarted = true;
      await writeTextFile(
        indexDir,
        `${id}.json`,
        JSON.stringify(record, null, 2),
      );
      fileMeta.push(record);
      succeeded++;
      showProgress("正在上传资源", fileIndex + 1, files.length, file.name);
    } catch (err) {
      const reason = `[${step}] ${err.name || "Error"}: ${err.message || err}`;
      const rollbackErrors = [];
      // 上传失败时尽量回滚半成品，避免共享盘留下无法被索引发现的文件。
      if (indexDir && indexWriteStarted) {
        try {
          await indexDir.removeEntry(`${id}.json`);
        } catch (rollbackErr) {
          rollbackErrors.push("索引回滚失败：" + rollbackErr.message);
        }
      }
      if (resourceDir) {
        try {
          await resourceDir.removeEntry(storedName);
        } catch (rollbackErr) {
          if (rollbackErr.name !== "NotFoundError")
            rollbackErrors.push("文件回滚失败：" + rollbackErr.message);
        }
      }
      const fullReason = rollbackErrors.length
        ? `${reason}；${rollbackErrors.join("；")}。请运行“检查索引”`
        : reason;
      console.error("上传失败 ->", file.name, fullReason, err);
      failures.push(`${file.name}：${fullReason}`);
    }
  }

  renderMain();
  renderTOC();
  updateFooterStat();

  uploadInProgress = false;
  const progressPanel = document.getElementById("taskProgress");
  if (progressPanel) {
    progressPanel.querySelector("b").textContent = "上传任务完成";
    progressPanel.querySelector("small").textContent =
      `成功 ${succeeded} 个，失败 ${failures.length} 个`;
    setTimeout(() => progressPanel.remove(), 5000);
  }
  if (failures.length) {
    console.warn("本次上传失败详情：", failures);
    toast(`成功 ${succeeded} 个，失败 ${failures.length} 个｜${failures[0]}`);
  } else {
    toast(`已上传 ${succeeded} 个文件到学校网盘「${c.label}」`);
  }
}
async function handleFileAct(act, key) {
  const rec = fileMeta.find((f) => f.id === key || f.key === key);
  if (!rec) {
    toast("资源索引不存在，请刷新公共索引");
    return;
  }
  try {
    if (act === "associate") {
      openAssociationEditor(rec);
      return;
    }
    if (act === "delete") {
      const ok = await askConfirm(
        "移入回收站？",
        "移入回收站",
        `「${rec.name}」将移入共享回收站，可恢复或永久删除。`,
        true,
      );
      if (!ok) return;
      await ensureConnectedForWrite();
      const operationRoot = rootHandle;
      await trashOneRecord(rec, operationRoot);
      fileMeta = fileMeta.filter((f) => f.id !== rec.id && f.key !== rec.key);
      await refreshTrashIndex(operationRoot);
      renderMain();
      renderTOC();
      updateFooterStat();
      toast("已移入回收站，可在顶部回收站中恢复");
    } else {
      const handle = await resolveFileHandle(rec);
      const blob = await handle.getFile();
      if (act === "download") {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = rec.name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      } else if (act === "preview") openPreview({ ...rec, blob });
    }
  } catch (e) {
    console.error(e);
    toast("操作失败：" + (e.message || e));
  }
}
function openPreview(rec) {
  const modal = $("modal");
  if (modal._url) {
    URL.revokeObjectURL(modal._url);
    modal._url = null;
  }
  const url = URL.createObjectURL(rec.blob);
  const type = (rec.type || "").toLowerCase();
  const name = rec.name.toLowerCase();
  const body = $("modalBody");
  body.replaceChildren();
  let preview;
  if (
    type.startsWith("image/") ||
    /\.(gif|png|jpe?g|webp|svg|bmp)$/.test(name)
  ) {
    preview = document.createElement("img");
    preview.alt = rec.name;
    preview.src = url;
  } else if (type.startsWith("video/") || /\.(mp4|webm|mov|ogv)$/.test(name)) {
    preview = document.createElement("video");
    preview.src = url;
    preview.controls = true;
    preview.autoplay = true;
    preview.preload = "metadata";
    preview.addEventListener(
      "error",
      () => {
        const fallback = document.createElement("div");
        fallback.className = "modal-fallback";
        fallback.textContent =
          "当前浏览器无法解码此视频格式或编码，请下载后使用本地播放器打开。";
        preview.replaceWith(fallback);
      },
      { once: true },
    );
  } else if (type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a)$/.test(name)) {
    preview = document.createElement("audio");
    preview.src = url;
    preview.controls = true;
  } else if (type === "application/pdf" || name.endsWith(".pdf")) {
    preview = document.createElement("iframe");
    preview.src = url;
    preview.title = rec.name;
  } else {
    preview = templateElement("tpl-preview-fallback");
    preview.querySelector('[data-field="extension"]').textContent = extOf(
      rec.name,
    );
    preview.querySelector('[data-field="name"]').textContent = rec.name;
    preview.querySelector('[data-field="meta"]').textContent =
      `${fmtSize(rec.size)} · 该格式暂不支持在线预览`;
    const download = preview.querySelector('[data-field="download"]');
    download.href = url;
    download.download = rec.name;
    download.style.background = "var(--brand)";
    download.style.border = "none";
  }
  body.appendChild(preview);
  $("modalTitle").textContent = rec.name;
  $("modal").classList.add("show");
  $("modal")._url = url;
}
function closeModal() {
  $("modal").classList.remove("show");
  if ($("modal")._url) {
    URL.revokeObjectURL($("modal")._url);
    $("modal")._url = null;
  }
  $("modalBody").replaceChildren();
}

/* ==================== 教学记录备份（资源文件与公共索引已在 SMB 中） ==================== */
async function exportBackup() {
  clearTimeout(textTimer);
  flushText();
  const texts = {};
  ALL_SECTIONS.forEach((s) => {
    const t = getText(s.id);
    if (t.mistakes || t.reflection) texts[s.id] = t;
  });
  const payload = {
    app: "高中物理教学工作台",
    version: 2,
    exportedAt: Date.now(),
    texts,
    notice: "资源文件及公共索引保存在学校 SMB 网盘，不包含在本备份中。",
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const d = new Date(),
    stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = `高中物理教学记录备份_${stamp}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  toast(`已导出 ${Object.keys(texts).length} 节教学记录（不含网盘文件）`);
}
function importBackup() {
  const inp = document.createElement("input");
  inp.type = "file";
  inp.accept = ".json,application/json";
  inp.onchange = async () => {
    const f = inp.files[0];
    if (!f) return;
    try {
      const p = JSON.parse(await f.text());
      if (
        !p ||
        p.app !== "高中物理教学工作台" ||
        !p.texts ||
        typeof p.texts !== "object" ||
        Array.isArray(p.texts)
      ) {
        toast("备份文件格式不正确");
        return;
      }
      const entries = Object.entries(p.texts);
      for (const [sid, t] of entries) {
        const normalized = normalizeSectionId(sid);
        if (
          !SEC_MAP[normalized] ||
          !t ||
          typeof t !== "object" ||
          Array.isArray(t) ||
          (t.mistakes != null && typeof t.mistakes !== "string") ||
          (t.reflection != null && typeof t.reflection !== "string") ||
          (t.updatedAt != null && !Number.isFinite(Number(t.updatedAt)))
        ) {
          throw new Error(`第 ${sid} 条记录的数据结构无效，未导入任何内容`);
        }
      }
      if (
        !(await askConfirm(
          "导入教学记录",
          "确认导入",
          `备份包含 ${Object.keys(p.texts || {}).length} 节教学记录。导入将覆盖对应章节的本机记录；学校网盘中的文件不会改变，是否继续？`,
          true,
        ))
      )
        return;
      for (const [sid, t] of entries)
        setText(normalizeSectionId(sid), {
          mistakes: t.mistakes || "",
          reflection: t.reflection || "",
        });
      renderAll();
      toast("教学记录导入完成");
    } catch (e) {
      console.error(e);
      toast("导入失败：" + (e.message || "文件格式有误"));
    }
  };
  inp.click();
}
function renderAll() {
  renderModGrid();
  renderTOC();
  renderMain();
  updateFooterStat();
  if (batchMode) updateBatchBar();
}

/* ==================== 事件绑定 & 初始化 ==================== */
$("btnToggleAll").onclick = () => {
  const m = CURRICULUM.find((x) => x.id === curModId);
  const allOpen = m.chapters.every((_, ci) =>
    openChapters.has(m.id + ":" + ci),
  );
  if (allOpen) {
    m.chapters.forEach((_, ci) => openChapters.delete(m.id + ":" + ci));
  } else {
    expandAllCurrentModule();
  }
  renderTOC();
};
$("searchInput").oninput = (e) => {
  searchQ = e.target.value;
  $("searchClr").style.display = searchQ ? "block" : "none";
  renderTOC();
};
$("searchClr").onclick = () => {
  $("searchInput").value = "";
  searchQ = "";
  $("searchClr").style.display = "none";
  renderTOC();
};
$("btnTrash").onclick = openTrash;
$("btnBatch").onclick = () => setBatchMode(!batchMode);
$("btnExport").onclick = exportBackup;
$("btnImport").onclick = importBackup;
$("btnConnect").onclick = connectShare;
$("btnWelcomeConnect").onclick = connectShare;
$("btnCheckIndex").onclick = checkAndRepairIndex;
$("btnRefresh").onclick = async () => {
  try {
    if (!rootHandle) {
      toast("请先连接网盘");
      return;
    }
    if (!(await requestWritePermission(rootHandle))) {
      connectionState = "needs-permission";
      updateConnectionUI("网盘授权已失效，请恢复连接", false);
      toast("请点击顶部“恢复连接”重新授权");
      return;
    }
    await refreshPublicIndex(true);
  } catch (e) {
    toast("刷新失败：" + (e.message || e));
  }
};
$("modalClose").onclick = closeModal;
$("modal").onclick = (e) => {
  if (e.target === $("modal")) closeModal();
};
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeModal();
    if ($("confirmMask")._done) $("confirmMask")._done(false);
  }
});
/* 事件委托：统一处理所有文件行的 预览/下载/删除 按钮，避免 :has() 兼容问题 */
$("main").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-act]");
  if (btn) handleFileAct(btn.dataset.act, btn.dataset.key);
});

window.addEventListener("pagehide", () => {
  clearTimeout(textTimer);
  try {
    flushText();
  } catch (e) {
    console.warn("页面离开时保存教学记录失败", e);
  }
});

/* 启动：先尝试恢复上次授权的共享目录，再渲染工作台 */
(async function init() {
  try {
    loadTemplates();
    await openConnectionDB();
    expandAllCurrentModule();
    renderAll();
    await tryRestoreShare();
  } catch (e) {
    console.error("初始化失败", e);
    updateConnectionUI("初始化失败，请刷新网页", false);
  }
})();
