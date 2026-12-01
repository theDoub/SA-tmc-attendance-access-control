const state = {
  factories: {},
  employees: [],
  activeTab: "attempts",
  currentToken: null,
  lastValidToken: null,
  hasScannedCurrentToken: false,
};

const $ = (id) => document.getElementById(id);

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || res.statusText);
  }
  return res.json();
}

function renderQrMatrix(token) {
  const box = $("qr-visual-container");
  if (!token) {
    box.innerHTML = '<span style="font-size:11px;color:#6b7280">Chưa có QR</span>';
    return;
  }
  const size = 21;
  const cells = [];
  let h = 2166136261;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const isFinder = (r, c) =>
    (r < 7 && c < 7) || (r < 7 && c >= size - 7) || (r >= size - 7 && c < 7);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      let on = false;
      if (isFinder(r, c)) {
        const lr = r >= size - 7 ? r - (size - 7) : r;
        const lc = c >= size - 7 ? c - (size - 7) : c;
        on = lr === 0 || lr === 6 || lc === 0 || lc === 6 || (lr >= 2 && lr <= 4 && lc >= 2 && lc <= 4);
      } else {
        const idx = (r * size + c) % token.length;
        on = ((token.charCodeAt(idx) + r * 3 + c * 7 + (h & 0xff)) % 2) === 0;
      }
      if (on) cells.push(`<rect x="${c}" y="${r}" width="1" height="1" fill="#111827"/>`);
    }
  }
  box.innerHTML = `<svg viewBox="0 0 ${size} ${size}" width="84" height="84">${cells.join("")}</svg>`;
}

const IDLE_PIPELINE_STEPS = [
  { step: "1. Nhận QR tại Edge", detail: "Chờ payload từ scanner", state: "skipped" },
  { step: "2. Xác thực chữ ký và claims", detail: "PublicKeyQrValidator · Ed25519", state: "skipped" },
  { step: "3. Chống sử dụng lại QR", detail: "ReplayGuardStore · jti", state: "skipped" },
  { step: "4. Đánh giá policy tại cổng", detail: "AccessPolicyEvaluator", state: "skipped" },
  { step: "5. Lưu access attempt", detail: "SQLite access_attempts", state: "skipped" },
  { step: "6. Nhận controller ACK", detail: "GateAdapter · chưa phải passage", state: "skipped" },
  { step: "7. Xác nhận physical passage", detail: "Cảm biến passage", state: "skipped" },
  { step: "8. Commit attendance + outbox", detail: "Một SQLite transaction", state: "skipped" },
  { step: "9. Đồng bộ Hub bất đồng bộ", detail: "Outbox SyncService", state: "skipped" },
];

function setAckEvidence(ackText, ackClass, evText, evClass) {
  const ackEl = $("pill-controller-ack");
  const evEl = $("pill-passage-evidence");
  if (ackEl) {
    ackEl.textContent = ackText;
    ackEl.className = `pill ${ackClass}`;
  }
  if (evEl) {
    evEl.textContent = evText;
    evEl.className = `pill ${evClass}`;
  }
}

function updateGateVisual(status, reasonCode) {
  const arm = $("gate-arm-group");
  const led = $("gate-led");
  const badge = $("gate-status-badge");
  const cap = $("gate-svg-caption");
  const banner = $("last-outcome-banner");

  arm.setAttribute("class", "gate-arm-locked");
  led.setAttribute("class", "led-neutral");
  badge.className = "pill pill-neutral";
  banner.className = "outcome-banner outcome-neutral";

  if (!status) {
    badge.textContent = "LOCKED";
    cap.textContent = "LOCKED - Awaiting Scan";
    banner.textContent = "Sẵn sàng. Hãy tạo QR rồi bấm Quét QR tại cổng.";
    setAckEvidence("Đang chờ", "pill-neutral", "Đang chờ", "pill-neutral");
    return;
  }

  badge.textContent = status;
  if (status === "PASSAGE_CONFIRMED") {
    arm.setAttribute("class", "gate-arm-open");
    led.setAttribute("class", "led-ok");
    badge.className = "pill pill-online";
    cap.textContent = "PASSAGE CONFIRMED (Attendance Persisted)";
    banner.className = "outcome-banner outcome-ok";
    banner.textContent = `Cho phép qua cổng và đã ghi nhận chấm công (${status}).`;
    setAckEvidence("ACKNOWLEDGED", "pill-online", "CONFIRMED", "pill-online");
  } else if (status === "PASSAGE_UNRESOLVED") {
    arm.setAttribute("class", "gate-arm-open");
    led.setAttribute("class", "led-warn");
    badge.className = "pill pill-warn";
    cap.textContent = `UNRESOLVED (${reasonCode || "NO_PASSAGE"})`;
    banner.className = "outcome-banner outcome-warn";
    banner.textContent = `Cổng đã mở nhưng chưa xác nhận người đi qua: ${reasonCode}. Chưa ghi chấm công.`;
    setAckEvidence("ACKNOWLEDGED", "pill-online", reasonCode || "NOT_CONFIRMED", "pill-warn");
  } else if (status.startsWith("UNLOCK_")) {
    arm.setAttribute("class", "gate-arm-denied");
    led.setAttribute("class", "led-err");
    badge.className = "pill pill-offline";
    cap.textContent = `${status} (${reasonCode || ""})`;
    banner.className = "outcome-banner outcome-err";
    banner.textContent = `Cổng gặp lỗi: ${status} (${reasonCode || "GATE_ERROR"}). Chưa ghi chấm công.`;
    setAckEvidence(status.replace("UNLOCK_", ""), "pill-offline", "NOT_CONFIRMED", "pill-neutral");
  } else {
    arm.setAttribute("class", "gate-arm-denied");
    led.setAttribute("class", "led-err");
    badge.className = "pill pill-offline";
    cap.textContent = `DENIED (${reasonCode || ""})`;
    banner.className = "outcome-banner outcome-err";
    banner.textContent = `Từ chối truy cập: ${reasonCode || "DENIED"}. Cổng vẫn khóa.`;
    setAckEvidence("NOT_CALLED", "pill-neutral", "NONE", "pill-neutral");
  }
}

const TIMELINE_STEP_LABELS = {
  "1. QR Received": "1. Nhận QR tại Edge",
  "2. Signature & Claims Checked": "2. Xác thực chữ ký và claims",
  "3. Replay Decision": "3. Chống sử dụng lại QR",
  "4. Access Policy Evaluated": "4. Đánh giá policy tại cổng",
  "5. AccessAttempt Persisted": "5. Lưu access attempt",
  "6. Gate Unlock Result": "6. Kết quả controller ACK",
  "7. Passage Confirmation Result": "7. Xác nhận physical passage",
  "8. Attendance + Outbox Persisted": "8. Commit attendance + outbox",
  "9. Hub Synchronization Status": "9. Đồng bộ Hub bất đồng bộ",
};

const TIMELINE_STATE_LABELS = {
  completed: "HOÀN TẤT",
  failed: "DỪNG TẠI ĐÂY",
  pending: "ĐANG CHỜ",
  skipped: "CHƯA THỰC HIỆN",
};

function localizeTimelineDetail(detail) {
  if (detail === "Skipped") return "Không thực hiện";
  if (detail === "Gate not called") return "Không gọi turnstile";
  if (detail === "GateAck.ACKNOWLEDGED") return "Controller đã ACK lệnh mở";
  if (detail === "PassageStatus.CONFIRMED") return "Cảm biến xác nhận đã đi qua";
  if (detail === "No attendance created") return "Không tạo attendance hoặc outbox";
  if (detail === "No outbox event") return "Không có outbox event";
  if (detail === "Ed25519 signature & required claims valid") {
    return "Chữ ký Ed25519 và claims bắt buộc hợp lệ";
  }
  if (detail === "jti accepted (unique)") return "jti hợp lệ và chưa từng sử dụng";
  return detail.replace(/^Station /, "Trạm ").replace(", Gate ", ", Cổng ");
}

function localizeTimelineStep(step) {
  return {
    ...step,
    step: TIMELINE_STEP_LABELS[step.step] || step.step,
    detail: localizeTimelineDetail(step.detail),
  };
}

function renderTimeline(steps) {
  const localizedSteps = steps.map(localizeTimelineStep);
  const localSteps = localizedSteps.slice(0, 8);
  const syncStep = localizedSteps[8] || {
    step: "9. Đồng bộ Hub bất đồng bộ",
    detail: "Chưa thực hiện",
    state: "skipped",
  };
  $("timeline-list").innerHTML = localSteps
    .map(
      (s) => `
    <li class="tl-item tl-${s.state}">
      <span class="tl-dot"></span>
      <div>
        <div class="tl-title-row">
          <strong>${s.step}</strong>
          <span class="tl-state">${TIMELINE_STATE_LABELS[s.state] || s.state}</span>
        </div>
        <p>${s.detail}</p>
      </div>
    </li>`
    )
    .join("");
  const syncBox = $("timeline-sync-stage");
  if (syncBox) {
    syncBox.innerHTML = `
      <div class="tl-item tl-${syncStep.state}">
        <span class="tl-dot"></span>
        <div>
          <div class="tl-title-row">
            <strong>${syncStep.step}</strong>
            <span class="tl-state">${TIMELINE_STATE_LABELS[syncStep.state] || syncStep.state}</span>
          </div>
          <p>${syncStep.detail}</p>
        </div>
      </div>`;
  }
}

function applyState(s) {
  state.factories = s.factories;
  state.employees = s.employees;

  if ($("select-factory").options.length === 0) {
    for (const fid of Object.keys(s.factories)) {
      $("select-factory").add(new Option(fid, fid));
    }
    syncFactorySelection();
  }
  if ($("select-employee").options.length === 0) {
    for (const emp of s.employees) {
      const opt = new Option(`${emp.display_name} (${emp.role})`, emp.employee_id);
      $("select-employee").add(opt);
    }
    updateEmployeeNote();
  }

  $("select-gate-scenario").value = s.gate_scenario;

  const hubOnline = s.connectivity.connected;
  const pill = $("hub-status-pill");
  pill.textContent = hubOnline ? "Hub: ONLINE" : "Hub: OFFLINE";
  pill.className = hubOnline ? "pill pill-online" : "pill pill-offline";
  const wanBanner = $("wan-link-banner");
  const wanLabel = $("wan-link-label");
  if (wanBanner && wanLabel) {
    wanBanner.className = hubOnline ? "wan-link wan-online" : "wan-link wan-offline";
    wanLabel.textContent = hubOnline
      ? "Đường truyền Edge \u2194 Hub: ONLINE"
      : "Đường truyền Edge \u2194 Hub: OFFLINE (Edge vẫn xử lý cục bộ)";
  }
  const flowLink = $("sync-flow-link");
  const flowHub = $("sync-flow-hub");
  const flowSub = $("sync-flow-hub-sub");
  if (flowLink && flowHub && flowSub) {
    flowLink.className = hubOnline ? "sync-arrow sync-arrow-online" : "sync-arrow sync-arrow-offline";
    flowHub.className = hubOnline ? "sync-node sync-node-hub" : "sync-node sync-node-hub hub-offline";
    flowSub.textContent = hubOnline
      ? "Nhận event idempotent · ONLINE"
      : "Mất kết nối · Edge vẫn hoạt động";
  }
  const sideDot = $("sidebar-hub-dot");
  const sideText = $("sidebar-hub-text");
  if (sideDot && sideText) {
    sideDot.className = hubOnline ? "status-dot dot-online" : "status-dot dot-offline";
    sideText.textContent = hubOnline ? "Hub đang kết nối" : "Hub mất kết nối";
  }
  $("btn-toggle-hub").textContent = hubOnline ? "Chuyển Hub OFFLINE" : "Kết nối lại Hub";
  $("chk-lose-ack").checked = s.connectivity.lose_ack_once;

  $("kpi-pending").textContent = s.outbox_counts.PENDING;
  $("kpi-synced").textContent = s.outbox_counts.SYNCED;
  $("kpi-rejected").textContent = s.outbox_counts.REJECTED;
  $("kpi-conflict").textContent = s.outbox_counts.CONFLICT;
  $("kpi-hub").textContent = s.hub_event_count;
  $("kpi-failures").textContent = s.retry_worker.failures;

  if ($("stat-attempts")) $("stat-attempts").textContent = s.attempt_count;
  if ($("stat-attendance")) $("stat-attendance").textContent = s.attendance_count;
  if ($("stat-pending")) $("stat-pending").textContent = s.outbox_counts.PENDING;
  if ($("stat-synced")) $("stat-synced").textContent = s.outbox_counts.SYNCED;
  if ($("stat-hub")) $("stat-hub").textContent = s.hub_event_count;
  if ($("nav-badge-attempts")) $("nav-badge-attempts").textContent = s.attempt_count;
  if ($("nav-badge-pending")) $("nav-badge-pending").textContent = s.outbox_counts.PENDING;
  for (const buttonId of ["btn-quick-sync", "btn-flow-sync"]) {
    const button = $(buttonId);
    if (!button) continue;
    const pending = s.outbox_counts.PENDING;
    button.textContent = pending > 0 ? `Đồng bộ dữ liệu (${pending})` : "Đồng bộ dữ liệu";
    button.disabled = pending === 0 || !hubOnline;
    button.title = !hubOnline
      ? "Hub đang offline. Mở màn hình Kết nối & đồng bộ để bật lại."
      : pending === 0
        ? "Không có dữ liệu đang chờ đồng bộ."
        : "Gửi các sự kiện đang chờ lên Hub.";
  }
  if ($("stat-station-label")) {
    $("stat-station-label").textContent = `${$("input-station").value || "STATION_BD_01"} · ${
      $("select-gate").value || "GATE_01"
    }`;
  }

  $("cnt-attempts").textContent = s.attempt_count;
  $("cnt-attendance").textContent = s.attendance_count;
  $("cnt-outbox").textContent =
    s.outbox_counts.PENDING +
    s.outbox_counts.SYNCED +
    s.outbox_counts.REJECTED +
    s.outbox_counts.CONFLICT;

  const wBadge = $("sync-worker-badge");
  if (s.retry_worker.failures > 0) {
    wBadge.textContent = `Backoff: ${s.retry_worker.next_backoff_seconds}s`;
    wBadge.className = "pill pill-warn";
  } else {
    wBadge.textContent = "Sync worker sẵn sàng";
    wBadge.className = "pill pill-neutral";
  }
  $("sync-status-msg").textContent = s.retry_worker.last_message;
}

function syncFactorySelection() {
  const fid = $("select-factory").value;
  const info = state.factories[fid];
  if (!info) return;
  $("input-station").value = info.station_id;
  const gateSel = $("select-gate");
  const prev = gateSel.value;
  gateSel.innerHTML = "";
  for (const g of info.gates) {
    gateSel.add(new Option(g, g));
  }
  if (info.gates.includes(prev)) gateSel.value = prev;
}

function updateEmployeeNote() {
  const eid = $("select-employee").value;
  const emp = state.employees.find((e) => e.employee_id === eid);
  $("employee-policy-note").textContent = emp ? emp.policy_summary : "";
}

let qrExpiryTimer = null;

function updateQrExpiry(expUnix) {
  if (qrExpiryTimer) {
    clearInterval(qrExpiryTimer);
    qrExpiryTimer = null;
  }
  const el = $("qr-expiry-badge");
  if (!el) return;
  if (!expUnix) {
    el.textContent = "Chưa có QR đang hoạt động";
    el.className = "qr-expiry";
    return;
  }
  const render = () => {
    const remaining = Math.floor(expUnix - Date.now() / 1000);
    if (remaining > 0) {
      el.textContent = `Hết hạn sau ${remaining}s`;
      el.className = "qr-expiry qr-expiry-valid";
    } else {
      el.textContent = "QR đã hết hạn";
      el.className = "qr-expiry qr-expiry-expired";
      state.currentToken = null;
      updateFlowActions();
      if (qrExpiryTimer) {
        clearInterval(qrExpiryTimer);
        qrExpiryTimer = null;
      }
    }
  };
  render();
  qrExpiryTimer = setInterval(render, 1000);
}

function updateFlowActions() {
  const scanButton = $("btn-scan-qr");
  const replayButton = $("btn-replay-qr");
  const hint = $("flow-action-hint");

  scanButton.disabled = !state.currentToken;
  replayButton.disabled = !state.hasScannedCurrentToken || !state.lastValidToken;

  if (state.currentToken) {
    hint.textContent = "QR đã sẵn sàng. Tiếp theo, bấm Quét QR tại cổng.";
    hint.className = "flow-action-hint is-ready";
  } else if (state.hasScannedCurrentToken) {
    hint.textContent = "QR đã được sử dụng. Bạn có thể thử quét lại để kiểm tra chống replay.";
    hint.className = "flow-action-hint";
  } else {
    hint.textContent = "Tạo QR để mở khóa bước quét.";
    hint.className = "flow-action-hint";
  }
}

function clearTransientFlow() {
  state.currentToken = null;
  state.lastValidToken = null;
  state.hasScannedCurrentToken = false;
  $("qr-token-preview").textContent = "Chưa tạo QR";
  $("qr-claims-preview").textContent = "{}";
  updateQrExpiry(null);
  renderQrMatrix(null);
  updateGateVisual(null, null);
  renderTimeline(IDLE_PIPELINE_STEPS);
  updateFlowActions();
}

async function issueQr(malformed = false) {
  const employee_id = $("select-employee").value;
  const station_id = $("input-station").value;
  const data = await api("/demo/credentials", {
    method: "POST",
    body: JSON.stringify({ employee_id, station_id, malformed }),
  });
  state.currentToken = malformed ? null : data.token;
  state.hasScannedCurrentToken = false;
  if (!malformed) state.lastValidToken = data.token;
  $("qr-token-preview").textContent = `${data.token.slice(0, 42)}... (${data.token.length} chars)`;
  $("qr-claims-preview").textContent = JSON.stringify(data.claims, null, 2);
  updateQrExpiry(malformed ? null : data.claims?.exp);
  renderQrMatrix(data.token);
  updateFlowActions();
  return data.token;
}

async function performScan(token) {
  const res = await api("/demo/scan", {
    method: "POST",
    body: JSON.stringify({
      factory_id: $("select-factory").value,
      station_id: $("input-station").value,
      gate_id: $("select-gate").value,
      direction: $("select-direction").value,
      payload: token,
      gate_scenario: $("select-gate-scenario").value,
    }),
  });
  updateGateVisual(res.attempt.status, res.attempt.reason_code);
  renderTimeline(res.timeline);
  if (state.currentToken === token) {
    state.currentToken = null;
    state.hasScannedCurrentToken = true;
  }
  updateFlowActions();
  applyState(res.state);
  await loadTable();
}

function statusPillHtml(val) {
  if (val === "PASSAGE_CONFIRMED" || val === "SYNCED" || val === "ACKNOWLEDGED") {
    return `<span class="pill pill-online">${val}</span>`;
  }
  if (val === "PENDING" || val === "PASSAGE_UNRESOLVED") {
    return `<span class="pill pill-warn">${val}</span>`;
  }
  if (val === "DENIED" || val === "REJECTED" || val === "CONFLICT" || val.startsWith("UNLOCK_")) {
    return `<span class="pill pill-offline">${val}</span>`;
  }
  return `<span class="pill pill-neutral">${val}</span>`;
}

async function renderRecentActivity() {
  const box = $("recent-activity-list");
  if (!box) return;
  const attempts = await api("/demo/attempts");
  const recent = attempts.slice(0, 3);
  if (!recent.length) {
    box.innerHTML = '<div class="empty-note">No scans yet.</div>';
    return;
  }
  box.innerHTML = recent
    .map(
      (r) => `<div class="recent-row">
      <div>
        <strong>${r.subject_id || "unknown"}</strong>
        <div class="recent-meta">${r.gate_id} · ${r.direction} · ${r.reason_code || "OK"}</div>
      </div>
      ${statusPillHtml(r.status)}
    </div>`
    )
    .join("");
}

async function loadTable() {
  const rows = await api(`/demo/${state.activeTab}`);
  const thead = $("db-thead");
  const tbody = $("db-tbody");

  if (state.activeTab === "attempts") {
    thead.innerHTML =
      "<tr><th>Attempt ID</th><th>Subject</th><th>Station / Gate</th><th>Dir</th><th>Status</th><th>Reason</th><th>Received At</th></tr>";
    tbody.innerHTML = rows.length
      ? rows
          .map(
            (r) => `<tr>
        <td><code>${r.access_attempt_id}</code></td>
        <td>${r.subject_id || "-"}</td>
        <td>${r.station_id} / ${r.gate_id}</td>
        <td>${r.direction}</td>
        <td>${statusPillHtml(r.status)}</td>
        <td>${r.reason_code || "-"}</td>
        <td>${r.received_at}</td>
      </tr>`
          )
          .join("")
      : '<tr><td colspan="7" style="color:#64748b;text-align:center;padding:18px;">No access attempts recorded yet.</td></tr>';
  } else if (state.activeTab === "attendance") {
    thead.innerHTML =
      "<tr><th>Seq</th><th>Transaction ID</th><th>Attempt ID</th><th>Employee</th><th>Gate</th><th>Dir</th><th>Policy</th><th>ACK</th><th>Evidence</th><th>Outbox</th><th>Event Time</th></tr>";
    tbody.innerHTML = rows.length
      ? rows
          .map(
            (r) => `<tr>
        <td><strong>${r.source_sequence}</strong></td>
        <td><code>${r.transaction_id.slice(0, 13)}...</code></td>
        <td><code>${r.access_attempt_id}</code></td>
        <td>${r.employee_id}</td>
        <td>${r.gate_id}</td>
        <td>${r.direction}</td>
        <td>${r.policy_version}</td>
        <td>${statusPillHtml(r.controller_ack)}</td>
        <td>${r.confirmation_evidence}</td>
        <td>${statusPillHtml(r.sync_status)}</td>
        <td>${r.event_time}</td>
      </tr>`
          )
          .join("")
      : '<tr><td colspan="11" style="color:#64748b;text-align:center;padding:18px;">No attendance records persisted yet.</td></tr>';
  } else {
    thead.innerHTML =
      "<tr><th>Transaction ID</th><th>Sync Status</th><th>Seq</th><th>Employee</th><th>Gate</th><th>Created At</th><th>Rejection</th></tr>";
    tbody.innerHTML = rows.length
      ? rows
          .map(
            (r) => `<tr>
        <td><code>${r.transaction_id.slice(0, 13)}...</code></td>
        <td>${statusPillHtml(r.sync_status)}</td>
        <td>${r.source_sequence}</td>
        <td>${r.employee_id}</td>
        <td>${r.gate_id}</td>
        <td>${r.created_at}</td>
        <td>${r.rejection_reason || "-"}</td>
      </tr>`
          )
          .join("")
      : '<tr><td colspan="7" style="color:#64748b;text-align:center;padding:18px;">No outbox events queued yet.</td></tr>';
  }
  await renderRecentActivity();
}

async function init() {
  const s = await api("/demo/state");
  applyState(s);
  clearTransientFlow();
  await loadTable();
  await applyScenarioPreset("s1", document.querySelector('.scenario-btn[data-scenario="s1"]'));
}

$("select-factory").addEventListener("change", () => {
  syncFactorySelection();
  clearTransientFlow();
});
$("select-direction").addEventListener("change", () => {
  const dirLabel = $("gate-dir-label");
  if (dirLabel) {
    dirLabel.textContent = $("select-direction").value === "EXIT" ? "\u2190 EXIT" : "ENTRY \u2192";
  }
  clearTransientFlow();
});
$("select-gate").addEventListener("change", clearTransientFlow);
$("select-employee").addEventListener("change", () => {
  updateEmployeeNote();
  clearTransientFlow();
});
$("select-gate-scenario").addEventListener("change", async () => {
  const s = await api("/demo/connectivity", {
    method: "POST",
    body: JSON.stringify({ gate_scenario: $("select-gate-scenario").value }),
  });
  applyState(s);
  clearTransientFlow();
});

$("btn-gen-qr").addEventListener("click", () => issueQr(false));
$("btn-scan-qr").addEventListener("click", async () => {
  if (state.currentToken) await performScan(state.currentToken);
});
$("btn-replay-qr").addEventListener("click", async () => {
  if (state.lastValidToken && state.hasScannedCurrentToken) {
    await performScan(state.lastValidToken);
  }
});
$("btn-malformed-qr").addEventListener("click", async () => {
  const tok = await issueQr(true);
  await performScan(tok);
});

$("btn-toggle-hub").addEventListener("click", async () => {
  const currentlyOnline = $("hub-status-pill").textContent.includes("ONLINE");
  const s = await api("/demo/connectivity", {
    method: "POST",
    body: JSON.stringify({ connected: !currentlyOnline }),
  });
  applyState(s);
});

$("chk-lose-ack").addEventListener("change", async () => {
  const s = await api("/demo/connectivity", {
    method: "POST",
    body: JSON.stringify({ lose_ack_once: $("chk-lose-ack").checked }),
  });
  applyState(s);
});

$("btn-sync-now").addEventListener("click", async () => {
  const res = await api("/demo/sync", { method: "POST", body: JSON.stringify({ mode: "sync" }) });
  applyState(res.state);
  await loadTable();
});

$("btn-retry-now").addEventListener("click", async () => {
  const res = await api("/demo/sync", { method: "POST", body: JSON.stringify({ mode: "retry" }) });
  applyState(res.state);
  await loadTable();
});

$("btn-refresh").addEventListener("click", async () => {
  applyState(await api("/demo/state"));
  await loadTable();
});

$("btn-reset").addEventListener("click", async () => {
  const s = await api("/demo/reset", { method: "POST" });
  clearTransientFlow();
  applyState(s);
  await loadTable();
});

$("btn-demo-mode").addEventListener("click", () => {
  const active = document.body.classList.toggle("presentation-mode");
  const btn = $("btn-demo-mode");
  btn.textContent = active ? "Thoát trình chiếu" : "Chế độ trình chiếu";
  btn.className = active ? "btn btn-primary" : "btn btn-secondary";
});

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", async () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.activeTab = btn.dataset.tab;
    await loadTable();
  });
});

const SCENARIO_PRESETS = {
  s1: {
    employee_id: "emp_001",
    gate_id: "GATE_01",
    gate_scenario: "acked_with_passage",
    connected: true,
    lose_ack_once: false,
    guide: "TC-01: QR hợp lệ + policy ALLOW → passage confirmed → 1 attendance + 1 outbox PENDING.",
  },
  s2: {
    employee_id: "emp_001",
    gate_id: "GATE_01",
    gate_scenario: "acked_with_passage",
    connected: true,
    lose_ack_once: false,
    guide: "Bổ sung: QR sai định dạng → QR_MALFORMED → không gọi turnstile, không tạo attendance.",
  },
  s3: {
    employee_id: "emp_001",
    gate_id: "GATE_01",
    gate_scenario: "acked_with_passage",
    connected: true,
    lose_ack_once: false,
    guide: "TC-02: Dùng lại chính QR đã được chấp nhận → QR_REPLAYED → không tạo attendance thứ hai.",
  },
  s4: {
    employee_id: "emp_002",
    gate_id: "GATE_01",
    gate_scenario: "acked_with_passage",
    connected: true,
    lose_ack_once: false,
    guide: "Bổ sung: QR hợp lệ nhưng policy DENY tại GATE_01 → không gửi lệnh mở cổng.",
  },
  s5: {
    employee_id: "emp_001",
    gate_id: "GATE_01",
    gate_scenario: "rejected",
    connected: true,
    lose_ack_once: false,
    guide: "Bổ sung: Policy ALLOW nhưng turnstile từ chối lệnh → có access attempt, không có attendance.",
  },
  s6: {
    employee_id: "emp_001",
    gate_id: "GATE_01",
    gate_scenario: "acked_with_passage",
    connected: false,
    lose_ack_once: false,
    guide: "TC-03: Hub OFFLINE → passage vẫn được lưu local + outbox PENDING → kết nối lại → SYNCED.",
  },
  s7: {
    employee_id: "emp_001",
    gate_id: "GATE_01",
    gate_scenario: "acked_with_passage",
    connected: true,
    lose_ack_once: true,
    guide: "Bổ sung: Hub đã commit nhưng Edge mất ACK → retry cùng transaction_id → không tạo bản ghi trùng.",
  },
};

async function applyScenarioPreset(scenarioId, button) {
  const preset = SCENARIO_PRESETS[scenarioId];
  if (!preset) return;

  document.querySelectorAll(".scenario-btn").forEach((item) => item.classList.remove("active"));
  if (button) button.classList.add("active");

  $("select-factory").value = "BINH_DUONG";
  syncFactorySelection();
  $("select-gate").value = preset.gate_id;
  $("select-direction").value = "ENTRY";
  $("gate-dir-label").textContent = "ENTRY \u2192";
  $("select-employee").value = preset.employee_id;
  updateEmployeeNote();
  $("select-gate-scenario").value = preset.gate_scenario;
  $("scenario-guide-text").textContent = preset.guide;

  const s = await api("/demo/connectivity", {
    method: "POST",
    body: JSON.stringify({
      connected: preset.connected,
      lose_ack_once: preset.lose_ack_once,
      gate_scenario: preset.gate_scenario,
    }),
  });
  applyState(s);
  clearTransientFlow();
  switchView("gate");
}

document.querySelectorAll(".scenario-btn").forEach((btn) => {
  btn.addEventListener("click", () => applyScenarioPreset(btn.dataset.scenario, btn));
});

const VIEW_TITLES = {
  gate: "Quét QR tại cổng",
  ledger: "Dữ liệu đã lưu",
  sync: "Kết nối & đồng bộ",
};

function switchView(viewName) {
  document.querySelectorAll(".nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === viewName);
  });
  document.querySelectorAll(".admin-view").forEach((v) => {
    v.classList.toggle("active", v.id === `view-${viewName}`);
  });
  if ($("page-breadcrumb")) {
    $("page-breadcrumb").textContent = VIEW_TITLES[viewName] || "Quét QR tại cổng";
  }
}

document.querySelectorAll(".nav-item").forEach((btn) => {
  btn.addEventListener("click", () => switchView(btn.dataset.view));
});

if ($("btn-goto-ledger")) {
  $("btn-goto-ledger").addEventListener("click", () => switchView("ledger"));
}

async function syncPendingEvents() {
  const res = await api("/demo/sync", {
    method: "POST",
    body: JSON.stringify({ mode: "sync" }),
  });
  applyState(res.state);
  await loadTable();
}

for (const buttonId of ["btn-quick-sync", "btn-flow-sync"]) {
  const button = $(buttonId);
  if (button) button.addEventListener("click", syncPendingEvents);
}

init();
