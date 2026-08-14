"use strict";

const DIRECTIONS = [
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

const DEFAULTS = Object.freeze({
  map: 1,
  seed: 7,
  maxStep: 1000,
  treasureCount: 10,
  buffCount: 2,
  pursuit: "official-astar-v1",
  monsterInterval: 300,
  monsterSpeedup: 500,
  talentCooldown: 100,
  buffCooldown: 200,
});

const STORAGE_KEY = "chase-game-platform/config-v1";

const ids = [
  "connectionChip", "connectionText", "helpButton", "helpDialog", "episodeState",
  "environmentId", "arenaShell", "arenaCanvas", "arenaEmpty", "mapBadge", "seedBadge",
  "viewModeLabel", "coordinateReadout", "replayBar", "returnLiveButton", "replayPlayButton",
  "replaySlider", "replayCounter", "stepMetric", "maxStepMetric", "stepProgress", "scoreMetric",
  "scoreDeltaMetric", "treasureMetric", "treasureTarget", "threatMetric", "threatCaption",
  "latencyMetric", "sessionForm", "mapInput", "seedInput", "maxStepInput", "treasureInput",
  "buffInput", "pursuitInput", "monsterIntervalInput", "monsterSpeedupInput",
  "talentCooldownInput", "buffCooldownInput", "newEpisodeButton", "resetEpisodeButton",
  "restoreDefaultsButton", "policyInput", "rateInput", "rateOutput", "playButton",
  "singleStepButton", "actionPad", "flashToggleButton", "actionModeIndicator",
  "flashCooldownBar", "flashCooldownText", "buffDurationBar", "buffDurationText",
  "exportReplayButton", "importReplayInput", "traceCanvas", "traceCaption", "eventLog", "toast",
];

const el = Object.fromEntries(ids.map((id) => [id, document.getElementById(id)]));

const app = {
  sessionId: null,
  state: null,
  observation: null,
  map: null,
  metadata: null,
  config: { ...DEFAULTS },
  busy: false,
  playing: false,
  runnerTimer: null,
  flashMode: false,
  eventHistory: [],
  scoreHistory: [],
  latencies: [],
  mapTexture: null,
  mapTextureKey: null,
  mode: "live",
  replay: null,
  replayIndex: 0,
  replayTimer: null,
  toastTimer: null,
};

function numberValue(input) {
  return Number.parseInt(input.value, 10);
}

function setFormValues(config) {
  el.mapInput.value = String(config.map);
  el.seedInput.value = String(config.seed);
  el.maxStepInput.value = String(config.maxStep);
  el.treasureInput.value = String(config.treasureCount);
  el.buffInput.value = String(config.buffCount);
  el.pursuitInput.value = config.pursuit;
  el.monsterIntervalInput.value = String(config.monsterInterval);
  el.monsterSpeedupInput.value = String(config.monsterSpeedup);
  el.talentCooldownInput.value = String(config.talentCooldown);
  el.buffCooldownInput.value = String(config.buffCooldown);
}

function readFormConfig() {
  const config = {
    map: numberValue(el.mapInput),
    seed: numberValue(el.seedInput),
    maxStep: numberValue(el.maxStepInput),
    treasureCount: numberValue(el.treasureInput),
    buffCount: numberValue(el.buffInput),
    pursuit: el.pursuitInput.value,
    monsterInterval: numberValue(el.monsterIntervalInput),
    monsterSpeedup: numberValue(el.monsterSpeedupInput),
    talentCooldown: numberValue(el.talentCooldownInput),
    buffCooldown: numberValue(el.buffCooldownInput),
  };
  if (config.monsterInterval !== -1 && config.monsterInterval < 11) {
    throw new Error("第二只怪物出现时间必须为 -1 或 11—2000");
  }
  if (config.monsterSpeedup !== -1 && config.monsterSpeedup < 1) {
    throw new Error("怪物加速时间必须为 -1 或 1—2000");
  }
  return config;
}

function requestPayload(config) {
  return {
    seed: config.seed,
    config: {
      env_conf: {
        map: [config.map],
        map_random: false,
        treasure_count: config.treasureCount,
        buff_count: config.buffCount,
        buff_cooldown: config.buffCooldown,
        talent_cooldown: config.talentCooldown,
        monster_interval: config.monsterInterval,
        monster_speedup: config.monsterSpeedup,
        monster_pursuit: config.pursuit,
        max_step: config.maxStep,
      },
    },
  };
}

async function api(path, options = {}) {
  const init = { ...options, headers: { ...(options.headers || {}) } };
  if (init.body && typeof init.body !== "string") {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(init.body);
  }
  const response = await fetch(path, init);
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : await response.text();
  if (!response.ok) {
    const message = payload && typeof payload === "object" ? payload.message : payload;
    throw new Error(message || `HTTP ${response.status}`);
  }
  return payload;
}

function setConnection(status, text) {
  el.connectionChip.classList.remove("online", "offline");
  if (status) el.connectionChip.classList.add(status);
  el.connectionText.textContent = text;
}

function showToast(message, error = false) {
  window.clearTimeout(app.toastTimer);
  el.toast.textContent = message;
  el.toast.classList.toggle("error", error);
  el.toast.classList.add("visible");
  app.toastTimer = window.setTimeout(() => el.toast.classList.remove("visible"), 3200);
}

function setBusy(value) {
  app.busy = value;
  el.newEpisodeButton.disabled = value;
  renderControls();
}

async function createSession(event) {
  if (event) event.preventDefault();
  if (!el.sessionForm.reportValidity() || app.busy) return;

  let config;
  try {
    config = readFormConfig();
  } catch (error) {
    showToast(error.message, true);
    return;
  }

  stopRunner();
  stopReplay();
  setBusy(true);
  const previousSession = app.sessionId;
  try {
    const payload = await api("/api/sessions", { method: "POST", body: requestPayload(config) });
    app.sessionId = payload.session_id;
    app.config = config;
    app.mode = "live";
    app.replay = null;
    app.eventHistory = [];
    app.scoreHistory = [];
    app.latencies = [];
    applyLivePayload(payload, true);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    if (previousSession) {
      api(`/api/sessions/${previousSession}`, { method: "DELETE" }).catch(() => {});
    }
    showToast(`回合已创建 · ${payload.state.env_id}`);
  } catch (error) {
    setConnection("offline", "核心异常");
    showToast(`创建失败：${error.message}`, true);
  } finally {
    setBusy(false);
  }
}

async function resetSession() {
  if (!app.sessionId || app.busy) return;
  let config;
  try {
    config = readFormConfig();
  } catch (error) {
    showToast(error.message, true);
    return;
  }
  stopRunner();
  setBusy(true);
  try {
    const payload = await api(`/api/sessions/${app.sessionId}/reset`, {
      method: "POST",
      body: requestPayload(config),
    });
    app.config = config;
    app.mode = "live";
    app.eventHistory = [];
    app.scoreHistory = [];
    app.latencies = [];
    applyLivePayload(payload, true);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    showToast("已按当前配置进入下一回合");
  } catch (error) {
    showToast(`重置失败：${error.message}`, true);
  } finally {
    setBusy(false);
  }
}

function applyLivePayload(payload, fresh = false) {
  app.state = payload.state;
  app.observation = payload.observation;
  if (payload.map) {
    app.map = payload.map;
    app.metadata = payload.metadata;
    app.mapTexture = null;
    app.mapTextureKey = null;
  }
  if (Number.isFinite(payload.timing_ms)) {
    app.latencies.push(payload.timing_ms);
    if (app.latencies.length > 80) app.latencies.shift();
  }
  if (fresh) app.scoreHistory = [];
  app.scoreHistory.push({ step: app.state.step_no, score: app.state.score });
  if (app.scoreHistory.length > 2000) app.scoreHistory.shift();
  appendEvents(app.state);
  renderAll();
}

function appendEvents(state) {
  const events = Array.isArray(state.events) ? state.events : [];
  for (const event of events) {
    app.eventHistory.push({ step: state.step_no, event });
  }
  if (app.eventHistory.length > 120) {
    app.eventHistory.splice(0, app.eventHistory.length - 120);
  }
}

function currentState() {
  if (app.mode === "replay" && app.replay) {
    return app.replay.document.frames[app.replayIndex] || null;
  }
  return app.state;
}

function currentMap() {
  return app.mode === "replay" && app.replay ? app.replay.document.map : app.map;
}

function currentMetadata() {
  return app.mode === "replay" && app.replay ? app.replay.document.metadata : app.metadata;
}

function currentMaxStep() {
  const metadata = currentMetadata();
  return metadata?.rules?.max_step ?? app.config.maxStep;
}

function treasureCountFor(state) {
  if (!state) return 0;
  if (app.mode === "live") {
    return app.observation?.observation?.frame_state?.heroes?.treasure_collected_count ?? 0;
  }
  const rules = currentMetadata()?.rules;
  const stepScore = Number(rules?.step_score ?? 1.5);
  const treasureScore = Number(rules?.treasure_score ?? 100);
  if (treasureScore <= 0) return 0;
  return Math.max(0, Math.round((Number(state.score) - Number(state.step_no) * stepScore) / treasureScore));
}

function scoreDeltaFor(state) {
  if (!state) return 0;
  if (Number.isFinite(state.score_delta)) return state.score_delta;
  const points = activeScoreHistory();
  if (points.length < 2) return 0;
  return points.at(-1).score - points.at(-2).score;
}

function activeScoreHistory() {
  if (app.mode === "replay" && app.replay) {
    return app.replay.document.frames.slice(0, app.replayIndex + 1).map((frame) => ({
      step: Number(frame.step_no || 0),
      score: Number(frame.score || 0),
    }));
  }
  return app.scoreHistory;
}

function renderAll() {
  renderMetrics();
  renderControls();
  renderEvents();
  drawArena();
  drawTrace();
}

function renderMetrics() {
  const state = currentState();
  if (!state) return;
  const maxStep = currentMaxStep();
  const progress = Math.min(1, Number(state.step_no) / Math.max(1, maxStep));
  el.stepMetric.textContent = String(state.step_no);
  el.maxStepMetric.textContent = `/ ${maxStep}`;
  el.stepProgress.style.setProperty("--progress", `${progress}`);
  el.scoreMetric.textContent = Number(state.score || 0).toFixed(1);
  const delta = scoreDeltaFor(state);
  el.scoreDeltaMetric.textContent = `${delta >= 0 ? "+" : ""}${delta.toFixed(1)} THIS STEP`;
  el.treasureMetric.textContent = String(treasureCountFor(state));
  const rules = currentMetadata()?.rules;
  el.treasureTarget.textContent = `/ ${rules?.treasure_count ?? app.config.treasureCount}`;

  const hero = state.hero;
  const monsters = Array.isArray(state.monsters) ? state.monsters : [];
  const distances = hero ? monsters.map((monster) => Math.hypot(monster.x - hero.x, monster.z - hero.z)) : [];
  const threat = distances.length ? Math.min(...distances) : null;
  if (threat === null) {
    el.threatMetric.textContent = "--";
    el.threatCaption.textContent = "NO SIGNAL";
  } else {
    el.threatMetric.textContent = threat.toFixed(1);
    el.threatCaption.textContent = threat <= 3 ? "CRITICAL" : threat <= 8 ? "CLOSE" : "CELLS AWAY";
  }

  const latencies = app.latencies;
  const average = latencies.length ? latencies.reduce((sum, value) => sum + value, 0) / latencies.length : null;
  el.latencyMetric.textContent = average === null ? "--" : average.toFixed(2);

  const mapId = currentMetadata()?.map_id ?? state.map_id;
  const seed = currentMetadata()?.seed ?? app.config.seed;
  el.mapBadge.textContent = mapId == null ? "--" : String(mapId).padStart(2, "0");
  el.seedBadge.textContent = seed == null ? "--" : String(seed);
  el.environmentId.textContent = currentMetadata()?.env_id || state.env_id || "REPLAY";
  if (hero) {
    el.coordinateReadout.textContent = `X ${String(hero.x).padStart(3, "0")} / Z ${String(hero.z).padStart(3, "0")}`;
  }

  const flashRemaining = Number(hero?.flash_remaining ?? 0);
  const flashMax = Number(rules?.talent_cooldown ?? app.config.talentCooldown);
  const flashReady = flashRemaining === 0;
  el.flashCooldownText.textContent = flashReady ? "READY" : String(flashRemaining);
  el.flashCooldownBar.style.transform = `scaleX(${flashReady ? 1 : Math.max(0, 1 - flashRemaining / Math.max(1, flashMax))})`;
  const buffRemaining = Number(hero?.buff_remaining ?? 0);
  const buffMax = Number(rules?.buff_duration ?? 50);
  el.buffDurationText.textContent = buffRemaining ? String(buffRemaining) : "IDLE";
  el.buffDurationBar.style.transform = `scaleX(${Math.min(1, buffRemaining / Math.max(1, buffMax))})`;

  el.arenaEmpty.hidden = true;
  el.viewModeLabel.textContent = app.mode === "replay" ? "REPLAY FEED" : "LIVE FEED";
  el.replayBar.hidden = app.mode !== "replay";
  if (app.mode === "replay" && app.replay) {
    const count = app.replay.document.frames.length;
    el.replaySlider.max = String(Math.max(0, count - 1));
    el.replaySlider.value = String(app.replayIndex);
    el.replayCounter.textContent = `${String(app.replayIndex + 1).padStart(4, "0")} / ${String(count).padStart(4, "0")}`;
    el.episodeState.textContent = "回放";
    el.episodeState.className = "state-badge replay";
  } else if (state.terminated) {
    el.episodeState.textContent = state.events?.includes("caught") ? "被捕获" : "已结束";
    el.episodeState.className = "state-badge caught";
  } else if (state.truncated) {
    el.episodeState.textContent = "达到步数";
    el.episodeState.className = "state-badge done";
  } else {
    el.episodeState.textContent = app.playing ? "策略运行中" : "运行中";
    el.episodeState.className = "state-badge running";
  }
}

function renderControls() {
  const state = app.state;
  const liveReady = Boolean(app.sessionId && state && !state.terminated && !state.truncated && app.mode === "live");
  const canAct = liveReady && !app.busy && !app.playing;
  const policyIsManual = el.policyInput.value === "manual";
  el.resetEpisodeButton.disabled = !app.sessionId || app.busy;
  el.exportReplayButton.disabled = !app.sessionId;
  el.playButton.disabled = !liveReady || app.busy || policyIsManual;
  el.singleStepButton.disabled = !canAct || policyIsManual;
  el.playButton.textContent = app.playing ? "暂停策略" : "运行策略";

  const legal = app.observation?.observation?.legal_action || Array(16).fill(1);
  const offset = app.flashMode ? 8 : 0;
  el.actionPad.querySelectorAll("button[data-action]").forEach((button) => {
    const action = Number(button.dataset.action) + offset;
    button.disabled = !canAct || !legal[action];
  });
  el.flashToggleButton.disabled = !canAct;
  el.actionPad.classList.toggle("flash-mode", app.flashMode);
  el.flashToggleButton.querySelector("span").textContent = app.flashMode ? "FLASH" : "MOVE";
  el.actionModeIndicator.textContent = app.flashMode ? "FLASH / 8—15" : "MOVE / 0—7";
}

async function sendAction(action, { automatic = false } = {}) {
  if (!app.sessionId || app.busy || app.mode !== "live") return false;
  if (app.state?.terminated || app.state?.truncated) {
    stopRunner();
    return false;
  }
  app.busy = true;
  renderControls();
  try {
    const payload = await api(`/api/sessions/${app.sessionId}/step`, {
      method: "POST",
      body: { action },
    });
    applyLivePayload(payload);
    if (payload.state.terminated || payload.state.truncated) {
      stopRunner();
      const result = payload.state.terminated ? "智能体被捕获，回合结束" : "已达到最大步数";
      showToast(result, payload.state.terminated);
    }
    return true;
  } catch (error) {
    stopRunner();
    showToast(`动作执行失败：${error.message}`, true);
    return false;
  } finally {
    app.busy = false;
    renderControls();
    if (!automatic && app.flashMode) toggleFlashMode(false);
  }
}

function toggleFlashMode(force) {
  app.flashMode = typeof force === "boolean" ? force : !app.flashMode;
  renderControls();
}

function legalActions() {
  const mask = app.observation?.observation?.legal_action || Array(16).fill(1);
  return mask.map((allowed, action) => allowed ? action : null).filter((action) => action !== null);
}

function mapCanStep(map, source, direction) {
  const [dx, dz] = direction;
  const target = [source[0] + dx, source[1] + dz];
  if (!map?.cells?.[target[1]] || map.cells[target[1]][target[0]] !== 1) return false;
  if (dx && dz) {
    const horizontal = map.cells[source[1]]?.[source[0] + dx] === 1;
    const vertical = map.cells[source[1] + dz]?.[source[0]] === 1;
    return horizontal || vertical;
  }
  return true;
}

function projectedTarget(action) {
  const state = app.state;
  const map = app.map;
  if (!state?.hero || !map) return [0, 0];
  const direction = DIRECTIONS[action % 8];
  const isFlash = action >= 8;
  const limit = isFlash ? (direction[0] && direction[1] ? 8 : 10) : 1;
  let position = [state.hero.x, state.hero.z];
  for (let index = 0; index < limit; index += 1) {
    if (!mapCanStep(map, position, direction)) break;
    position = [position[0] + direction[0], position[1] + direction[1]];
  }
  return position;
}

function choosePolicyAction() {
  const legal = legalActions();
  if (!legal.length) return 0;
  if (el.policyInput.value === "random") {
    return legal[Math.floor(Math.random() * legal.length)];
  }

  const state = app.state;
  const treasures = (state.organs || []).filter((organ) => organ.active && organ.type === "treasure");
  const monsters = state.monsters || [];
  const hero = state.hero;
  const nearestTreasure = treasures.length
    ? Math.min(...treasures.map((item) => Math.hypot(item.x - hero.x, item.z - hero.z)))
    : Infinity;
  const nearestMonster = monsters.length
    ? Math.min(...monsters.map((item) => Math.hypot(item.x - hero.x, item.z - hero.z)))
    : Infinity;

  const candidates = legal.filter((action) => {
    if (action < 8) return true;
    return nearestTreasure > 12 || nearestMonster < 9;
  });
  const pool = candidates.length ? candidates : legal;
  let bestScore = Infinity;
  let best = [];
  for (const action of pool) {
    const [x, z] = projectedTarget(action);
    const treasureDistance = treasures.length
      ? Math.min(...treasures.map((item) => Math.hypot(item.x - x, item.z - z)))
      : 18;
    const threatDistance = monsters.length
      ? Math.min(...monsters.map((item) => Math.hypot(item.x - x, item.z - z)))
      : 20;
    const dangerPenalty = threatDistance <= 2 ? 1000 : threatDistance <= 5 ? (6 - threatDistance) * 28 : 0;
    const flashPenalty = action >= 8 ? 2.5 : 0;
    const score = treasureDistance - Math.min(18, threatDistance) * 0.72 + dangerPenalty + flashPenalty;
    if (score < bestScore - 0.001) {
      bestScore = score;
      best = [action];
    } else if (Math.abs(score - bestScore) < 0.001) {
      best.push(action);
    }
  }
  return best[Math.floor(Math.random() * best.length)];
}

function toggleRunner() {
  if (app.playing) {
    stopRunner();
    renderAll();
    return;
  }
  if (el.policyInput.value === "manual") {
    showToast("请选择一个自动基线策略后再运行");
    return;
  }
  if (!app.sessionId || app.state?.terminated || app.state?.truncated || app.mode !== "live") return;
  app.playing = true;
  renderAll();
  runPolicyTick();
}

async function runPolicyTick() {
  if (!app.playing) return;
  const started = performance.now();
  const completed = await sendAction(choosePolicyAction(), { automatic: true });
  if (!app.playing || !completed) return;
  const interval = 1000 / Number(el.rateInput.value);
  const wait = Math.max(0, interval - (performance.now() - started));
  app.runnerTimer = window.setTimeout(runPolicyTick, wait);
}

function stopRunner() {
  app.playing = false;
  window.clearTimeout(app.runnerTimer);
  app.runnerTimer = null;
  renderControls();
}

function translateEvent(event) {
  if (event === "reset") return ["环境已重置，实体完成确定性布置", "important"];
  if (event === "caught") return ["智能体被追击者捕获", "danger"];
  if (event === "max_step") return ["达到最大步数，回合截断", "important"];
  if (event === "move_blocked") return ["移动方向被墙体阻挡", ""];
  if (event === "flash") return ["执行闪现动作", "important"];
  if (event === "flash_on_cooldown") return ["闪现仍在冷却", ""];
  if (event === "monster_speed_boost") return ["追击者速度提升", "danger"];
  if (event.startsWith("treasure:")) return [`收集宝箱 #${event.split(":")[1]}`, "positive"];
  if (event.startsWith("buff:")) return [`获得加速 Buff #${event.split(":")[1]}`, "positive"];
  if (event.startsWith("buff_respawn:")) return [`Buff #${event.split(":")[1]} 已刷新`, ""];
  if (event.startsWith("monster_spawn:")) return [`第二只追击者 #${event.split(":")[1]} 已出现`, "danger"];
  if (event.startsWith("monster_fallback:")) return [`追击者 #${event.split(":")[1]} 使用回退寻路`, ""];
  if (event.startsWith("monster_move:")) {
    const [, id, steps] = event.split(":");
    return [`追击者 #${id} 移动 ${steps} 格`, ""];
  }
  return [event, ""];
}

function replayEvents() {
  if (!app.replay) return [];
  const items = [];
  for (let index = 0; index <= app.replayIndex; index += 1) {
    const frame = app.replay.document.frames[index];
    for (const event of frame.events || []) items.push({ step: frame.step_no || index, event });
  }
  return items.slice(-40);
}

function renderEvents() {
  const history = app.mode === "replay" ? replayEvents() : app.eventHistory;
  const recent = history.slice(-12).reverse();
  el.eventLog.replaceChildren();
  if (!recent.length) {
    const item = document.createElement("li");
    item.className = "placeholder";
    item.innerHTML = "<span>0000</span><p>暂无环境事件</p>";
    el.eventLog.append(item);
    return;
  }
  for (const item of recent) {
    const [text, className] = translateEvent(item.event);
    const row = document.createElement("li");
    if (className) row.className = className;
    const step = document.createElement("span");
    step.textContent = String(item.step).padStart(4, "0");
    const copy = document.createElement("p");
    copy.textContent = text;
    row.append(step, copy);
    el.eventLog.append(row);
  }
}

function mapTexture(map) {
  if (!map?.cells) return null;
  const key = `${map.width}x${map.height}:${currentMetadata()?.map_id ?? "replay"}:${app.mode}`;
  if (app.mapTexture && app.mapTextureKey === key) return app.mapTexture;
  const canvas = document.createElement("canvas");
  canvas.width = map.width;
  canvas.height = map.height;
  const context = canvas.getContext("2d");
  const image = context.createImageData(map.width, map.height);
  for (let z = 0; z < map.height; z += 1) {
    for (let x = 0; x < map.width; x += 1) {
      const offset = (z * map.width + x) * 4;
      const road = map.cells[z][x] === 1;
      const color = road ? [29, 54, 59] : [6, 15, 19];
      image.data[offset] = color[0];
      image.data[offset + 1] = color[1];
      image.data[offset + 2] = color[2];
      image.data[offset + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  app.mapTexture = canvas;
  app.mapTextureKey = key;
  return canvas;
}

function fitCanvas(canvas) {
  const rect = canvas.getBoundingClientRect();
  const ratio = Math.min(2, window.devicePixelRatio || 1);
  const width = Math.max(1, Math.round(rect.width * ratio));
  const height = Math.max(1, Math.round(rect.height * ratio));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  const context = canvas.getContext("2d");
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  return { context, width: rect.width, height: rect.height, ratio };
}

function entityPoint(entity, bounds, map) {
  return [
    bounds.left + (entity.x + 0.5) * bounds.cell,
    bounds.top + (entity.z + 0.5) * bounds.cell,
  ];
}

function drawArena() {
  const { context, width, height } = fitCanvas(el.arenaCanvas);
  context.clearRect(0, 0, width, height);
  const state = currentState();
  const map = currentMap();
  if (!state || !map) return;

  const margin = Math.max(48, Math.min(width, height) * 0.08);
  const size = Math.max(1, Math.min(width - margin * 2, height - margin * 1.35));
  const left = (width - size) / 2;
  const top = (height - size) / 2;
  const cell = size / map.width;
  const bounds = { left, top, size, cell };

  context.save();
  context.shadowColor = "rgba(0, 0, 0, 0.42)";
  context.shadowBlur = 32;
  context.fillStyle = "#061015";
  context.fillRect(left - 8, top - 8, size + 16, size + 16);
  context.restore();

  context.imageSmoothingEnabled = false;
  context.drawImage(mapTexture(map), left, top, size, size);
  context.imageSmoothingEnabled = true;

  context.save();
  context.strokeStyle = "rgba(111, 193, 178, 0.10)";
  context.lineWidth = 1;
  for (let index = 0; index <= map.width; index += 16) {
    const offset = index * cell;
    context.beginPath();
    context.moveTo(left + offset, top);
    context.lineTo(left + offset, top + size);
    context.stroke();
    context.beginPath();
    context.moveTo(left, top + offset);
    context.lineTo(left + size, top + offset);
    context.stroke();
  }
  context.restore();

  if (state.hero) {
    const visionLeft = left + Math.max(0, state.hero.x - 10) * cell;
    const visionTop = top + Math.max(0, state.hero.z - 10) * cell;
    const visionRight = left + Math.min(map.width, state.hero.x + 11) * cell;
    const visionBottom = top + Math.min(map.height, state.hero.z + 11) * cell;
    context.fillStyle = "rgba(103, 229, 193, 0.035)";
    context.fillRect(visionLeft, visionTop, visionRight - visionLeft, visionBottom - visionTop);
    context.strokeStyle = "rgba(103, 229, 193, 0.62)";
    context.lineWidth = 1;
    context.strokeRect(visionLeft + 0.5, visionTop + 0.5, visionRight - visionLeft - 1, visionBottom - visionTop - 1);
  }

  for (const organ of state.organs || []) {
    if (!organ.active) continue;
    const [x, y] = entityPoint(organ, bounds, map);
    const radius = Math.max(2.5, cell * 0.72);
    context.save();
    if (organ.type === "treasure") {
      context.translate(x, y);
      context.rotate(Math.PI / 4);
      context.fillStyle = "#f4bd62";
      context.shadowColor = "rgba(244, 189, 98, 0.7)";
      context.shadowBlur = 7;
      context.fillRect(-radius, -radius, radius * 2, radius * 2);
    } else {
      context.strokeStyle = "#67b7ff";
      context.fillStyle = "rgba(103, 183, 255, 0.18)";
      context.lineWidth = Math.max(1.2, cell * 0.25);
      context.shadowColor = "rgba(103, 183, 255, 0.55)";
      context.shadowBlur = 7;
      context.beginPath();
      context.arc(x, y, radius * 1.15, 0, Math.PI * 2);
      context.fill();
      context.stroke();
    }
    context.restore();
  }

  for (const monster of state.monsters || []) {
    const [x, y] = entityPoint(monster, bounds, map);
    const radius = Math.max(4.4, cell * 1.05);
    context.save();
    context.fillStyle = "#ff7180";
    context.strokeStyle = "rgba(255, 160, 169, 0.78)";
    context.lineWidth = 1;
    context.shadowColor = "rgba(255, 113, 128, 0.68)";
    context.shadowBlur = 12;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
    context.stroke();
    context.shadowBlur = 0;
    context.strokeStyle = "rgba(255, 113, 128, 0.26)";
    context.beginPath();
    context.arc(x, y, radius * 2, 0, Math.PI * 2);
    context.stroke();
    context.restore();
  }

  if (state.hero) {
    const [x, y] = entityPoint(state.hero, bounds, map);
    const radius = Math.max(5.4, cell * 1.28);
    context.save();
    context.translate(x, y);
    context.fillStyle = "#67e5c1";
    context.strokeStyle = "#dffbf2";
    context.lineWidth = 1.2;
    context.shadowColor = "rgba(103, 229, 193, 0.8)";
    context.shadowBlur = 14;
    context.beginPath();
    context.moveTo(radius, 0);
    context.lineTo(-radius * 0.72, radius * 0.75);
    context.lineTo(-radius * 0.5, 0);
    context.lineTo(-radius * 0.72, -radius * 0.75);
    context.closePath();
    context.fill();
    context.stroke();
    context.restore();
  }

  context.strokeStyle = "rgba(103, 229, 193, 0.28)";
  context.lineWidth = 1;
  context.strokeRect(left - 0.5, top - 0.5, size + 1, size + 1);
}

function drawTrace() {
  const { context, width, height } = fitCanvas(el.traceCanvas);
  context.clearRect(0, 0, width, height);
  const points = activeScoreHistory();
  const padding = { left: 8, right: 8, top: 18, bottom: 18 };
  const chartWidth = Math.max(1, width - padding.left - padding.right);
  const chartHeight = Math.max(1, height - padding.top - padding.bottom);

  context.strokeStyle = "rgba(128, 147, 151, 0.11)";
  context.lineWidth = 1;
  for (let row = 0; row <= 3; row += 1) {
    const y = padding.top + chartHeight * row / 3;
    context.beginPath();
    context.moveTo(padding.left, y);
    context.lineTo(width - padding.right, y);
    context.stroke();
  }

  if (!points.length) {
    el.traceCaption.textContent = "等待回合";
    return;
  }
  const maxScore = Math.max(1, ...points.map((point) => point.score));
  const minStep = points[0].step;
  const maxStep = Math.max(minStep + 1, points.at(-1).step);
  const xFor = (step) => padding.left + (step - minStep) / (maxStep - minStep) * chartWidth;
  const yFor = (score) => padding.top + chartHeight - score / maxScore * chartHeight;
  const fill = context.createLinearGradient(0, padding.top, 0, height - padding.bottom);
  fill.addColorStop(0, "rgba(103, 229, 193, 0.22)");
  fill.addColorStop(1, "rgba(103, 229, 193, 0)");

  context.beginPath();
  points.forEach((point, index) => {
    const x = xFor(point.step);
    const y = yFor(point.score);
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  context.lineTo(xFor(points.at(-1).step), height - padding.bottom);
  context.lineTo(xFor(points[0].step), height - padding.bottom);
  context.closePath();
  context.fillStyle = fill;
  context.fill();

  context.beginPath();
  points.forEach((point, index) => {
    const x = xFor(point.step);
    const y = yFor(point.score);
    if (index === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  });
  context.strokeStyle = "#67e5c1";
  context.lineWidth = 1.6;
  context.stroke();
  const last = points.at(-1);
  context.fillStyle = "#67e5c1";
  context.beginPath();
  context.arc(xFor(last.step), yFor(last.score), 3.2, 0, Math.PI * 2);
  context.fill();
  el.traceCaption.textContent = `${points.length} 帧 · ${last.score.toFixed(1)} 分`;
}

async function exportReplay() {
  if (!app.sessionId) return;
  try {
    const replay = await api(`/api/sessions/${app.sessionId}/replay`);
    const blob = new Blob([JSON.stringify(replay, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${replay.metadata?.env_id || "chase-replay"}.json`;
    document.body.append(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast("回放 JSON 已导出");
  } catch (error) {
    showToast(`导出失败：${error.message}`, true);
  }
}

function validateReplay(documentValue) {
  if (!documentValue || documentValue.schema !== "chase-gamecore-replay/v1") {
    throw new Error("不是 chase-gamecore-replay/v1 回放");
  }
  if (!Array.isArray(documentValue.frames) || !documentValue.frames.length) {
    throw new Error("回放不包含有效帧");
  }
  if (!Array.isArray(documentValue.map?.cells) || !documentValue.map.width || !documentValue.map.height) {
    throw new Error("回放不包含有效地图");
  }
}

async function importReplay(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  if (file.size > 30 * 1024 * 1024) {
    showToast("回放文件超过 30 MiB，已拒绝载入", true);
    return;
  }
  try {
    const replay = JSON.parse(await file.text());
    validateReplay(replay);
    enterReplay(replay, file.name);
    showToast(`已载入回放 · ${file.name}`);
  } catch (error) {
    showToast(`导入失败：${error.message}`, true);
  }
}

function enterReplay(documentValue, name) {
  stopRunner();
  stopReplay();
  app.mode = "replay";
  app.replay = { document: documentValue, name };
  app.replayIndex = 0;
  app.mapTexture = null;
  app.mapTextureKey = null;
  renderAll();
}

function returnLive() {
  stopReplay();
  app.mode = "live";
  app.mapTexture = null;
  app.mapTextureKey = null;
  renderAll();
}

function toggleReplay() {
  if (!app.replay) return;
  if (app.replayTimer) {
    stopReplay();
    renderAll();
    return;
  }
  el.replayPlayButton.textContent = "暂停";
  const advance = () => {
    if (!app.replay) return;
    if (app.replayIndex >= app.replay.document.frames.length - 1) {
      stopReplay();
      renderAll();
      return;
    }
    app.replayIndex += 1;
    renderAll();
    app.replayTimer = window.setTimeout(advance, 1000 / Number(el.rateInput.value));
  };
  app.replayTimer = window.setTimeout(advance, 1000 / Number(el.rateInput.value));
}

function stopReplay() {
  window.clearTimeout(app.replayTimer);
  app.replayTimer = null;
  el.replayPlayButton.textContent = "播放";
}

function restoreDefaults() {
  setFormValues(DEFAULTS);
  showToast("参数已恢复为项目默认值");
}

function loadSavedConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && typeof saved === "object") return { ...DEFAULTS, ...saved };
  } catch {
    localStorage.removeItem(STORAGE_KEY);
  }
  return { ...DEFAULTS };
}

function bindEvents() {
  el.sessionForm.addEventListener("submit", createSession);
  el.resetEpisodeButton.addEventListener("click", resetSession);
  el.restoreDefaultsButton.addEventListener("click", restoreDefaults);
  el.flashToggleButton.addEventListener("click", () => toggleFlashMode());
  el.actionPad.querySelectorAll("button[data-action]").forEach((button) => {
    button.addEventListener("click", () => sendAction(Number(button.dataset.action) + (app.flashMode ? 8 : 0)));
  });
  el.policyInput.addEventListener("change", () => {
    if (el.policyInput.value === "manual") stopRunner();
    renderControls();
  });
  el.rateInput.addEventListener("input", () => {
    el.rateOutput.value = `${el.rateInput.value} step/s`;
    el.rateOutput.textContent = `${el.rateInput.value} step/s`;
  });
  el.playButton.addEventListener("click", toggleRunner);
  el.singleStepButton.addEventListener("click", () => sendAction(choosePolicyAction()));
  el.exportReplayButton.addEventListener("click", exportReplay);
  el.importReplayInput.addEventListener("change", importReplay);
  el.returnLiveButton.addEventListener("click", returnLive);
  el.replayPlayButton.addEventListener("click", toggleReplay);
  el.replaySlider.addEventListener("input", () => {
    stopReplay();
    app.replayIndex = Number(el.replaySlider.value);
    renderAll();
  });
  el.helpButton.addEventListener("click", () => el.helpDialog.showModal());

  document.addEventListener("keydown", (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === "f") {
      event.preventDefault();
      toggleFlashMode();
      return;
    }
    if (event.code === "Space") {
      event.preventDefault();
      toggleRunner();
      return;
    }
    const actionByKey = {
      d: 0, arrowright: 0,
      e: 1,
      w: 2, arrowup: 2,
      q: 3,
      a: 4, arrowleft: 4,
      z: 5,
      s: 6, arrowdown: 6,
      c: 7,
    };
    if (Object.hasOwn(actionByKey, key)) {
      event.preventDefault();
      const action = actionByKey[key] + (event.shiftKey ? 8 : 0);
      sendAction(action);
    }
  });

  const observer = new ResizeObserver(() => {
    drawArena();
    drawTrace();
  });
  observer.observe(el.arenaCanvas);
  observer.observe(el.traceCanvas);
}

async function boot() {
  setFormValues(loadSavedConfig());
  bindEvents();
  renderControls();
  drawTrace();
  try {
    const health = await api("/api/health");
    setConnection("online", health.status === "ok" ? "本地核心在线" : "状态未知");
    await createSession();
  } catch (error) {
    setConnection("offline", "连接失败");
    showToast(`平台后端不可用：${error.message}`, true);
  }
}

boot();
