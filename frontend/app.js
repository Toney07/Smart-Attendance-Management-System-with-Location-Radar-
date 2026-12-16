// ═══════════════════════════════════════════════════════════════
// Attendance Management System — Modern SPA Frontend
// ═══════════════════════════════════════════════════════════════

const state = {
  user: null,
  roleTab: "student",
  activeRoute: null,
  activeCameraStream: null,
  chartInstances: [],
  countdownTimers: [],
  liveMonitorTimer: null,
  prefillSession: null,
};

const ROLE_CONFIG = {
  student: {
    icon: "🎓",
    title: "Student Sign In",
    subtitle: "Access your attendance portal",
    idLabel: "Roll Number",
    idPlaceholder: "e.g., DATA001",
    showId: true,
    info: "<strong>New Student?</strong> Contact your administrator for account creation, then register your face from the Profile section.",
  },
  teacher: {
    icon: "👨‍🏫",
    title: "Teacher Sign In",
    subtitle: "Manage sessions & attendance",
    idLabel: "Teacher ID",
    idPlaceholder: "e.g., TECH001",
    showId: true,
    info: "Contact the administrator for teacher account creation and course assignments.",
  },
  admin: {
    icon: "🔐",
    title: "Administrator",
    subtitle: "System administration access",
    idLabel: "",
    idPlaceholder: "",
    showId: false,
    info: "Use administrator credentials to manage students, teachers, and system-wide analytics.",
  },
};

const NAV_BY_ROLE = {
  student: [
    { id: "student-mark", label: "Mark Attendance", icon: "📋" },
    { id: "student-view", label: "View Attendance", icon: "📊" },
    { id: "student-timetable", label: "Timetable", icon: "🗓️" },
    { id: "student-profile", label: "Profile", icon: "👤" },
  ],
  teacher: [
    { id: "teacher-start", label: "Start Session", icon: "🚀" },
    { id: "teacher-active", label: "Active Sessions", icon: "⚡" },
    { id: "teacher-timetable", label: "My Timetable", icon: "🗓️" },
    { id: "teacher-view", label: "View Attendance", icon: "📊" },
    { id: "teacher-history", label: "Session History", icon: "📜" },
  ],
  admin: [
    { id: "admin-dashboard", label: "Dashboard", icon: "📈" },
    { id: "admin-students", label: "Students", icon: "🎓" },
    { id: "admin-teachers", label: "Teachers", icon: "👨‍🏫" },
    { id: "admin-timetable", label: "Timetable", icon: "🗓️" },
    { id: "admin-logs", label: "Attendance Logs", icon: "📋" },
    { id: "admin-analytics", label: "Analytics", icon: "📊" },
  ],
};

// ── Utilities ──────────────────────────────────────────────────

function escapeHtml(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

async function api(url, options = {}) {
  const opts = {
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  };
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !url.includes("/api/auth/")) {
    state.user = null;
    renderAuthOrApp();
    throw new Error(data.error || "Session expired. Please sign in again.");
  }
  if (!res.ok) {
    const err = new Error(data.message || data.error || `Request failed (${res.status})`);
    err.data = data;
    throw err;
  }
  return data;
}

function showToast(message, type = "success") {
  const container = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  const icon = type === "success" ? "✅" : type === "error" ? "❌" : "⚠️";
  el.innerHTML = `<span>${icon}</span><span>${escapeHtml(message)}</span>`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(-6px)";
    el.style.transition = "all 0.2s ease";
    setTimeout(() => el.remove(), 220);
  }, 3600);
}

function downloadCSV(rows, columns, filename) {
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = columns.map(esc).join(",");
  const body = rows.map((r) => columns.map((c) => esc(r[c])).join(",")).join("\n");
  const blob = new Blob([header + "\n" + body], { type: "text/csv;charset=utf-8;" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  URL.revokeObjectURL(link.href);
}

function stopActiveCamera() {
  if (state.activeCameraStream) {
    state.activeCameraStream.getTracks().forEach((t) => t.stop());
    state.activeCameraStream = null;
  }
}

function clearChartsAndTimers() {
  state.chartInstances.forEach((c) => c.destroy());
  state.chartInstances = [];
  state.countdownTimers.forEach((id) => clearInterval(id));
  state.countdownTimers = [];
  if (state.liveMonitorTimer) {
    clearInterval(state.liveMonitorTimer);
    state.liveMonitorTimer = null;
  }
}

function getChartColors() {
  const isLight = document.documentElement.getAttribute("data-theme") === "light";
  return {
    text: isLight ? "#475569" : "#94a3b8",
    grid: isLight ? "rgba(15,23,42,0.07)" : "rgba(255,255,255,0.06)",
    palette: ["#3b82f6", "#8b5cf6", "#06b6d4", "#10b981", "#f59e0b", "#ef4444", "#ec4899"],
  };
}

function openModal(title, subtitle, bodyHtml) {
  document.getElementById("modal-title").textContent = title;
  document.getElementById("modal-subtitle").textContent = subtitle || "";
  document.getElementById("modal-body").innerHTML = bodyHtml;
  document.getElementById("modal-backdrop").classList.remove("hidden");
}

function closeModal() {
  if (state.liveMonitorTimer) {
    clearInterval(state.liveMonitorTimer);
    state.liveMonitorTimer = null;
  }
  document.getElementById("modal-backdrop").classList.add("hidden");
  document.getElementById("modal-body").innerHTML = "";
}

function openChangePasswordModal() {
  openModal(
    "🔑 Change Password",
    "Update your account password",
    `
      <form id="change-pw-form" class="form-stack">
        <div class="form-group">
          <label for="cpw-current">Current Password</label>
          <input id="cpw-current" type="password" required />
        </div>
        <div class="form-group">
          <label for="cpw-new">New Password (min 6 characters)</label>
          <input id="cpw-new" type="password" minlength="6" required />
        </div>
        <div class="form-group">
          <label for="cpw-confirm">Confirm New Password</label>
          <input id="cpw-confirm" type="password" minlength="6" required />
        </div>
        <button type="submit" class="btn btn-primary btn-full">Update Password</button>
      </form>
    `
  );
  document.getElementById("change-pw-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const cur = document.getElementById("cpw-current").value;
    const nw = document.getElementById("cpw-new").value;
    const cf = document.getElementById("cpw-confirm").value;
    if (nw !== cf) {
      showToast("New passwords do not match", "error");
      return;
    }
    try {
      const res = await api("/api/auth/change-password", {
        method: "POST",
        body: JSON.stringify({ current_password: cur, new_password: nw }),
      });
      closeModal();
      showToast(res.message, "success");
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

function mountRadarMapPicker(container, { latInput, lonInput, radInput }) {
  if (!window.L || !container) return null;
  const initLat = parseFloat(latInput.value) || 18.5204;
  const initLon = parseFloat(lonInput.value) || 73.8567;
  const initRad = parseFloat(radInput.value) || 100;

  // Insert search bar right before the map container if not already present
  if (!container.previousElementSibling?.classList?.contains("radar-search-bar")) {
    const searchRow = document.createElement("div");
    searchRow.className = "radar-search-bar";
    searchRow.style.cssText = "display:flex;gap:8px;align-items:center;";
    searchRow.innerHTML = `
      <input type="text" class="radar-place-inp" placeholder="🔍 Search college / building (e.g., SPPU Pune)..." style="flex:1;padding:0.48rem 0.75rem;border-radius:8px;border:1px solid var(--border-subtle);background:var(--bg-input);color:var(--text-primary);font-size:0.84rem;" />
      <button type="button" class="btn btn-ghost btn-sm radar-place-btn">Find</button>
    `;
    container.parentNode.insertBefore(searchRow, container);
    const inp = searchRow.querySelector(".radar-place-inp");
    const btn = searchRow.querySelector(".radar-place-btn");
    const doSearch = async () => {
      const q = inp.value.trim();
      if (!q) return;
      btn.disabled = true;
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`);
        const items = await res.json();
        if (items && items[0]) {
          latInput.value = Number(items[0].lat).toFixed(6);
          lonInput.value = Number(items[0].lon).toFixed(6);
          syncFromInputs(true);
          showToast(`Centered on ${items[0].display_name.split(",")[0]}`, "success");
        } else {
          showToast("Location not found. Click directly on the map.", "warning");
        }
      } catch {
        showToast("Map search unavailable. Click directly on the map.", "warning");
      } finally {
        btn.disabled = false;
      }
    };
    btn.addEventListener("click", doSearch);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); doSearch(); }
    });
  }

  const map = L.map(container).setView([initLat, initLon], 17);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "© OpenStreetMap",
  }).addTo(map);

  const marker = L.marker([initLat, initLon], { draggable: true }).addTo(map);
  marker.on("dragend", () => {
    const p = marker.getLatLng();
    latInput.value = p.lat.toFixed(6);
    lonInput.value = p.lng.toFixed(6);
    syncFromInputs(false);
  });
  const circle = L.circle([initLat, initLon], {
    radius: initRad,
    color: "#10b981",
    fillColor: "#10b981",
    fillOpacity: 0.18,
  }).addTo(map);

  const syncFromInputs = (recenter = true) => {
    const la = parseFloat(latInput.value);
    const lo = parseFloat(lonInput.value);
    const ra = Math.max(10, parseFloat(radInput.value) || 100);
    if (!isNaN(la) && !isNaN(lo)) {
      marker.setLatLng([la, lo]);
      circle.setLatLng([la, lo]);
      circle.setRadius(ra);
      if (recenter) map.setView([la, lo], map.getZoom());
    } else {
      circle.setRadius(ra);
    }
  };

  map.on("click", (e) => {
    latInput.value = e.latlng.lat.toFixed(6);
    lonInput.value = e.latlng.lng.toFixed(6);
    syncFromInputs(false);
  });

  latInput.addEventListener("input", () => syncFromInputs(true));
  lonInput.addEventListener("input", () => syncFromInputs(true));
  radInput.addEventListener("input", () => syncFromInputs(false));
  setTimeout(() => map.invalidateSize(), 200);
  return { map, syncFromInputs };
}

// ── Theme & Clock ──────────────────────────────────────────────

function initTheme() {
  const saved = localStorage.getItem("att_theme") || "dark";
  document.documentElement.setAttribute("data-theme", saved);
  updateThemeButtons();
}

function toggleTheme() {
  const current = document.documentElement.getAttribute("data-theme");
  const next = current === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  localStorage.setItem("att_theme", next);
  updateThemeButtons();
  if (state.user && state.activeRoute) {
    navigateTo(state.activeRoute);
  }
}

function updateThemeButtons() {
  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const authBtn = document.getElementById("auth-theme-toggle");
  const appLabel = document.getElementById("theme-toggle-label");
  if (authBtn) authBtn.textContent = isDark ? "☀️" : "🌙";
  if (appLabel) appLabel.textContent = isDark ? "☀️ Light Mode" : "🌙 Dark Mode";
}

function startClock() {
  const tick = () => {
    const el = document.getElementById("ist-clock");
    if (!el) return;
    try {
      const now = new Date().toLocaleTimeString("en-IN", {
        timeZone: "Asia/Kolkata",
        hour12: false,
      });
      el.textContent = `${now} IST`;
    } catch {
      el.textContent = new Date().toLocaleTimeString();
    }
  };
  tick();
  setInterval(tick, 1000);
}

// ── Auth View ──────────────────────────────────────────────────

function setRoleTab(role) {
  state.roleTab = role;
  document.querySelectorAll(".role-tab").forEach((btn) => {
    const active = btn.dataset.role === role;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-selected", active ? "true" : "false");
  });

  const cfg = ROLE_CONFIG[role];
  const avatar = document.getElementById("login-role-icon");
  avatar.textContent = cfg.icon;
  avatar.className = `role-avatar ${role}`;
  document.getElementById("login-role-title").textContent = cfg.title;
  document.getElementById("login-role-subtitle").textContent = cfg.subtitle;

  const idGroup = document.getElementById("login-id-group");
  idGroup.classList.toggle("hidden", !cfg.showId);
  if (cfg.showId) {
    document.getElementById("login-id-label").textContent = cfg.idLabel;
    document.getElementById("login-id").placeholder = cfg.idPlaceholder;
    document.getElementById("login-id").value = "";
  }
  document.getElementById("login-password").value = "";
  document.getElementById("login-password-label").textContent = role === "admin" ? "Admin Password" : "Password";
  document.getElementById("login-info-banner").innerHTML = `<span class="banner-icon">💡</span><span class="banner-text">${cfg.info}</span>`;
  document.getElementById("login-error").classList.add("hidden");
}

async function handleLoginSubmit(e) {
  e.preventDefault();
  const errEl = document.getElementById("login-error");
  errEl.classList.add("hidden");

  const role = state.roleTab;
  const id = document.getElementById("login-id").value.trim();
  const password = document.getElementById("login-password").value;

  const btn = document.getElementById("login-submit-btn");
  btn.disabled = true;
  btn.innerHTML = "<span>Signing in...</span>";

  try {
    const res = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ role, id, password }),
    });
    state.user = res.user;
    showToast(res.message, "success");
    // Request camera + GPS permissions immediately after login (mobile-friendly)
    requestPermissions(res.user.role);
    renderAuthOrApp();
  } catch (err) {
    errEl.textContent = `❌ ${err.message}`;
    errEl.classList.remove("hidden");
  } finally {
    btn.disabled = false;
    btn.innerHTML = "<span>Sign In</span>";
  }
}

async function handleLogout() {
  stopActiveCamera();
  clearChartsAndTimers();
  try {
    await api("/api/auth/logout", { method: "POST" });
  } catch {}
  state.user = null;
  state.activeRoute = null;
  renderAuthOrApp();
  showToast("Signed out", "success");
}

// ── Permission Request Helper (mobile-friendly) ────────────────

async function requestPermissions(role) {
  // On Android Chrome, getUserMedia must be triggered by a user gesture.
  // We show a full-screen permission onboarding card right after login.
  if (role === "admin") return; // admin doesn't need camera or GPS

  const main = document.getElementById("main-content");
  if (!main) return;

  // Check which permissions are still needed
  let cameraGranted = false;
  let gpsGranted = false;

  // Try to detect already-granted camera (non-blocking)
  try {
    if (navigator.permissions) {
      const cp = await navigator.permissions.query({ name: "camera" }).catch(() => null);
      if (cp && cp.state === "granted") cameraGranted = true;
    }
  } catch {}

  // Try to detect already-granted GPS
  try {
    if (navigator.permissions) {
      const gp = await navigator.permissions.query({ name: "geolocation" }).catch(() => null);
      if (gp && gp.state === "granted") gpsGranted = true;
    }
  } catch {}

  // If both already granted, skip the screen
  if (cameraGranted && gpsGranted) return;

  // Show permission onboarding in main content
  main.innerHTML = `
    <div class="card stack-md" style="max-width:480px;margin:2rem auto;text-align:center;">
      <div style="font-size:3rem;">📱</div>
      <h2 style="font-size:1.3rem;font-weight:800;color:var(--text-primary);">Enable Permissions</h2>
      <p style="color:var(--text-secondary);font-size:0.9rem;line-height:1.6;">
        This app needs <strong>Camera</strong> for face recognition and <strong>Location</strong>
        for the attendance radar. Tap each button below to allow access.
      </p>

      <div class="stack-md" style="gap:0.75rem;">
        ${!cameraGranted ? `
        <button id="perm-camera-btn" class="btn btn-primary btn-full" style="font-size:1rem;padding:1rem;">
          📷 Allow Camera Access
        </button>
        <div id="perm-camera-status" class="banner info hidden">
          <span>✅</span><span>Camera access granted!</span>
        </div>` : `
        <div class="banner success">
          <span>✅</span><span>Camera access already granted</span>
        </div>`}

        ${!gpsGranted ? `
        <button id="perm-gps-btn" class="btn btn-emerald btn-full" style="font-size:1rem;padding:1rem;">
          📍 Allow Location Access
        </button>
        <div id="perm-gps-status" class="banner info hidden">
          <span>✅</span><span>Location access granted!</span>
        </div>` : `
        <div class="banner success">
          <span>✅</span><span>Location access already granted</span>
        </div>`}
      </div>

      <button id="perm-continue-btn" class="btn btn-ghost btn-full" style="margin-top:0.5rem;">
        Continue to App →
      </button>
      <p style="font-size:0.75rem;color:var(--text-muted);">
        If a permission was denied, go to your browser's site settings and enable it manually, then reload the page.
      </p>
    </div>
  `;

  // Camera button — user tap triggers the native dialog
  const camBtn = main.querySelector("#perm-camera-btn");
  if (camBtn) {
    camBtn.addEventListener("click", async () => {
      camBtn.disabled = true;
      camBtn.textContent = "⏳ Opening camera...";
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "user" } },
          audio: false,
        });
        stream.getTracks().forEach(t => t.stop());
        camBtn.textContent = "✅ Camera Allowed!";
        camBtn.style.background = "linear-gradient(135deg,#10b981,#059669)";
        const st = main.querySelector("#perm-camera-status");
        if (st) { st.classList.remove("hidden"); st.className = "banner success"; st.innerHTML = "<span>✅</span><span>Camera access granted!</span>"; }
        cameraGranted = true;
      } catch (e) {
        camBtn.disabled = false;
        if (e.name === "NotAllowedError") {
          camBtn.textContent = "❌ Denied — Tap to try again";
          camBtn.style.background = "linear-gradient(135deg,#ef4444,#dc2626)";
          const st = main.querySelector("#perm-camera-status");
          if (st) { st.classList.remove("hidden"); st.className = "banner error"; st.innerHTML = "<span>❌</span><span>Camera denied. Go to browser Settings → Site Settings → Camera → Allow.</span>"; }
        } else {
          camBtn.textContent = "📷 Allow Camera Access";
        }
      }
    });
  }

  // GPS button — user tap triggers native dialog
  const gpsBtn = main.querySelector("#perm-gps-btn");
  if (gpsBtn) {
    gpsBtn.addEventListener("click", () => {
      gpsBtn.disabled = true;
      gpsBtn.textContent = "⏳ Getting location...";
      navigator.geolocation.getCurrentPosition(
        () => {
          gpsBtn.textContent = "✅ Location Allowed!";
          gpsBtn.style.background = "linear-gradient(135deg,#10b981,#059669)";
          const st = main.querySelector("#perm-gps-status");
          if (st) { st.classList.remove("hidden"); st.className = "banner success"; st.innerHTML = "<span>✅</span><span>Location access granted!</span>"; }
          gpsGranted = true;
        },
        (err) => {
          gpsBtn.disabled = false;
          gpsBtn.textContent = "📍 Allow Location Access";
          if (err.code === 1) {
            const st = main.querySelector("#perm-gps-status");
            if (st) { st.classList.remove("hidden"); st.className = "banner error"; st.innerHTML = "<span>❌</span><span>Location denied. Enable in browser site settings.</span>"; }
          }
        },
        { timeout: 10000, enableHighAccuracy: true }
      );
    });
  }

  // Continue button — goes to default page
  main.querySelector("#perm-continue-btn").addEventListener("click", () => {
    const defaultRoute = role === "teacher" ? "teacher-start" : "student-mark";
    navigateTo(defaultRoute);
  });
}

// ── App Shell & Navigation ─────────────────────────────────────

function renderAuthOrApp() {
  const authView = document.getElementById("auth-view");
  const appShell = document.getElementById("app-shell");

  if (!state.user) {
    stopActiveCamera();
    clearChartsAndTimers();
    authView.classList.remove("hidden");
    appShell.classList.add("hidden");
    setRoleTab(state.roleTab);
    return;
  }

  authView.classList.add("hidden");
  appShell.classList.remove("hidden");

  const u = state.user;
  const icon = u.role === "student" ? "🎓" : u.role === "teacher" ? "👨‍🏫" : "⚙️";
  const badgeClass = u.role === "student" ? "badge-blue" : u.role === "teacher" ? "badge-purple" : "badge-amber";

  document.getElementById("user-avatar").textContent = icon;
  document.getElementById("user-name").textContent = u.name;
  const badge = document.getElementById("user-role-badge");
  badge.textContent = u.role.toUpperCase();
  badge.className = `badge ${badgeClass}`;
  document.getElementById("user-id-label").textContent = u.role !== "admin" ? `ID: ${u.id}` : "";
  const cpwBtn = document.getElementById("change-pw-btn");
  if (cpwBtn) cpwBtn.classList.toggle("hidden", u.role === "admin");

  const navItems = NAV_BY_ROLE[u.role] || [];
  const navEl = document.getElementById("sidebar-nav");
  navEl.innerHTML = navItems
    .map(
      (item) => `
      <button class="nav-item" data-route="${item.id}">
        <span>${item.icon}</span>
        <span>${escapeHtml(item.label)}</span>
      </button>`
    )
    .join("");

  navEl.querySelectorAll(".nav-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      closeMobileSidebar();
      navigateTo(btn.dataset.route);
    });
  });

  const defaultRoute = navItems[0]?.id;
  if (defaultRoute) navigateTo(defaultRoute);
}

function closeMobileSidebar() {
  document.getElementById("sidebar").classList.remove("open");
  document.getElementById("sidebar-overlay").classList.add("hidden");
}

function navigateTo(routeId) {
  stopActiveCamera();
  clearChartsAndTimers();
  state.activeRoute = routeId;

  document.querySelectorAll(".nav-item").forEach((b) => {
    b.classList.toggle("active", b.dataset.route === routeId);
  });

  const navItem = (NAV_BY_ROLE[state.user.role] || []).find((i) => i.id === routeId);
  document.getElementById("page-heading").textContent = navItem ? navItem.label : "Dashboard";

  const main = document.getElementById("main-content");
  main.innerHTML = `<div class="card" style="text-align:center;color:var(--text-secondary);">Loading...</div>`;

  const routes = {
    "student-mark": renderStudentMarkAttendance,
    "student-view": renderStudentAttendanceView,
    "student-timetable": renderStudentTimetable,
    "student-profile": renderStudentProfile,
    "teacher-start": renderTeacherStartSession,
    "teacher-active": renderTeacherActiveSessions,
    "teacher-timetable": renderTeacherTimetable,
    "teacher-view": renderTeacherAttendanceView,
    "teacher-history": renderTeacherHistory,
    "admin-dashboard": renderAdminDashboard,
    "admin-students": renderAdminStudents,
    "admin-teachers": renderAdminTeachers,
    "admin-timetable": renderAdminTimetable,
    "admin-logs": renderAdminLogs,
    "admin-analytics": renderAdminAnalytics,
  };

  const fn = routes[routeId];
  if (fn) fn(main);
}

// ── Reusable Camera Studio ─────────────────────────────────────

async function mountCameraStudio(container, { actionLabel, onCapture }) {
  container.innerHTML = `
    <div class="camera-studio">
      <div class="camera-viewport">
        <video id="cam-video" autoplay playsinline muted class="mirrored"></video>
        <img id="cam-preview" class="hidden mirrored" alt="Captured preview" />
        <div class="camera-guide" id="cam-guide"><div class="camera-oval"></div></div>
        <div id="cam-auto-badge" class="auto-cap-badge hidden">3s</div>
      </div>
      <div class="camera-controls">
        <button type="button" id="cam-mirror-btn" class="btn btn-ghost btn-sm">🪞 Mirror</button>
        <button type="button" id="cam-boost-btn" class="btn btn-ghost btn-sm">✨ Low-Light Boost: ON</button>
        <button type="button" id="cam-snap-btn" class="btn btn-primary">📸 ${escapeHtml(actionLabel)}</button>
        <button type="button" id="cam-auto-btn" class="btn btn-emerald btn-sm">⚡ Auto-Capture (3s)</button>
        <button type="button" id="cam-retake-btn" class="btn btn-ghost hidden">🔄 Retake</button>
      </div>
      <div id="cam-status" style="width:100%;max-width:520px;"></div>
    </div>
  `;

  const video = container.querySelector("#cam-video");
  const preview = container.querySelector("#cam-preview");
  const guide = container.querySelector("#cam-guide");
  const snapBtn = container.querySelector("#cam-snap-btn");
  const autoBtn = container.querySelector("#cam-auto-btn");
  const autoBadge = container.querySelector("#cam-auto-badge");
  const retakeBtn = container.querySelector("#cam-retake-btn");
  const mirrorBtn = container.querySelector("#cam-mirror-btn");
  const boostBtn = container.querySelector("#cam-boost-btn");
  const statusEl = container.querySelector("#cam-status");

  let mirrored = true;
  let boostOn = true;
  mirrorBtn.addEventListener("click", () => {
    mirrored = !mirrored;
    video.classList.toggle("mirrored", mirrored);
    preview.classList.toggle("mirrored", mirrored);
  });
  boostBtn.addEventListener("click", () => {
    boostOn = !boostOn;
    boostBtn.textContent = `✨ Low-Light Boost: ${boostOn ? "ON" : "OFF"}`;
  });

  try {
    // Try front camera first (ideal for face recognition on phones)
    // Falls back to any available camera if "user" facing not available
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 960 }, height: { ideal: 720 }, facingMode: { ideal: "user" } },
        audio: false,
      });
    } catch (frontErr) {
      // Fallback: try without facingMode constraint (works on some Android devices)
      stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });
    }
    state.activeCameraStream = stream;
    video.srcObject = stream;
  } catch (err) {
    let errMsg = err.message;
    if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
      errMsg = "Camera permission denied. Please allow camera access in your browser settings and reload.";
    } else if (err.name === "NotFoundError") {
      errMsg = "No camera found on this device.";
    } else if (err.name === "NotReadableError") {
      errMsg = "Camera is in use by another app. Please close other camera apps and try again.";
    }
    statusEl.innerHTML = `<div class="banner error"><span>❌</span><span>${escapeHtml(errMsg)}</span></div>`;
    snapBtn.disabled = true;
    autoBtn.disabled = true;
    return;
  }

  const grabFrame = () => {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 480;
    const ctx = canvas.getContext("2d");
    if (boostOn) ctx.filter = "brightness(1.12) contrast(1.15) saturate(1.05)";
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.96);
  };

  const performCapture = async () => {
    statusEl.innerHTML = `<div class="banner info"><span>📸</span><span>Capturing 3-frame burst for higher accuracy...</span></div>`;
    const frames = [grabFrame()];
    for (let i = 0; i < 2; i++) {
      await new Promise((r) => setTimeout(r, 120));
      frames.push(grabFrame());
    }
    const dataUrl = frames[0];

    preview.src = dataUrl;
    preview.classList.remove("hidden");
    video.classList.add("hidden");
    guide.classList.add("hidden");
    snapBtn.classList.add("hidden");
    autoBtn.classList.add("hidden");
    retakeBtn.classList.remove("hidden");

    statusEl.innerHTML = `<div class="banner info"><span>⚙️</span><span>Analyzing image...</span></div>`;
    await onCapture(dataUrl, statusEl, () => {
      preview.classList.add("hidden");
      video.classList.remove("hidden");
      guide.classList.remove("hidden");
      snapBtn.classList.remove("hidden");
      autoBtn.classList.remove("hidden");
      retakeBtn.classList.add("hidden");
    }, frames);
  };

  snapBtn.addEventListener("click", performCapture);

  autoBtn.addEventListener("click", () => {
    let sec = 3;
    autoBtn.disabled = true;
    snapBtn.disabled = true;
    autoBadge.textContent = `Auto-capture in ${sec}s`;
    autoBadge.classList.remove("hidden");
    const timer = setInterval(() => {
      sec -= 1;
      if (sec <= 0) {
        clearInterval(timer);
        autoBadge.classList.add("hidden");
        autoBtn.disabled = false;
        snapBtn.disabled = false;
        performCapture();
      } else {
        autoBadge.textContent = `Auto-capture in ${sec}s`;
      }
    }, 1000);
    state.countdownTimers.push(timer);
  });

  retakeBtn.addEventListener("click", () => {
    preview.classList.add("hidden");
    video.classList.remove("hidden");
    guide.classList.remove("hidden");
    snapBtn.classList.remove("hidden");
    autoBtn.classList.remove("hidden");
    retakeBtn.classList.add("hidden");
    statusEl.innerHTML = "";
  });
}

// ═══════════════════════════════════════════════════════════════
// STUDENT PORTAL
// ═══════════════════════════════════════════════════════════════

async function renderStudentProfile(main) {
  try {
    const [{ student }, attData] = await Promise.all([
      api("/api/student/profile"),
      api("/api/student/attendance").catch(() => ({ records: [], subject_summary: [] })),
    ]);
    const faceBadge = student.has_face
      ? `<span class="badge badge-emerald">✅ Registered</span>`
      : `<span class="badge badge-amber">❌ Not Registered</span>`;

    const records = attData.records || [];
    const uniqueDays = [...new Set(records.map((r) => String(r.mark_time || "").slice(0, 10)).filter(Boolean))].sort().reverse();
    let streak = 0;
    if (uniqueDays.length) {
      streak = 1;
      for (let i = 1; i < uniqueDays.length; i++) {
        const prev = new Date(uniqueDays[i - 1] + "T00:00:00");
        const cur = new Date(uniqueDays[i] + "T00:00:00");
        const diffDays = Math.round((prev - cur) / 86400000);
        if (diffDays <= 2) streak += 1;
        else break;
      }
    }

    main.innerHTML = `
      <div class="kpi-grid">
        <div class="stat-card">
          <div class="stat-top"><div class="stat-icon blue">👤</div></div>
          <div class="stat-value" style="font-size:1.25rem;">${escapeHtml(student.name)}</div>
          <div class="stat-label">Full Name</div>
        </div>
        <div class="stat-card">
          <div class="stat-top"><div class="stat-icon purple">🆔</div></div>
          <div class="stat-value" style="font-size:1.25rem;">${escapeHtml(student.roll_number)}</div>
          <div class="stat-label">${escapeHtml(student.course)} (${escapeHtml(student.year)} ${escapeHtml(student.division)})</div>
        </div>
        <div class="stat-card">
          <div class="stat-top"><div class="stat-icon ${student.has_face ? "green" : "orange"}">📷</div></div>
          <div style="margin: 4px 0;">${faceBadge}</div>
          <div class="stat-label">Face Status</div>
        </div>
        <div class="stat-card">
          <div class="stat-top"><div class="stat-icon cyan">🔥</div></div>
          <div class="stat-value">${records.length} <span style="font-size:0.9rem;color:var(--text-secondary);">(${streak}d streak)</span></div>
          <div class="stat-label">Sessions Attended</div>
        </div>
      </div>

      <div class="card mb-1">
        <div class="form-grid-3">
          <div><div class="stat-label">Email</div><div style="margin-top:4px;font-weight:600;">${escapeHtml(student.email || "-")}</div></div>
          <div><div class="stat-label">Phone</div><div class="mono" style="margin-top:4px;font-weight:600;">${escapeHtml(student.phone || "-")}</div></div>
          <div><div class="stat-label">Registered Since</div><div class="mono" style="margin-top:4px;font-weight:600;">${escapeHtml(String(student.registration_date || "-").slice(0, 10))}</div></div>
        </div>
      </div>

      <div class="card stack-md">
        <div class="section-head" style="margin-bottom:0;">
          <div class="section-head-left">
            <div class="section-icon">📷</div>
            <div>
              <h3>Face Registration</h3>
              <p class="section-sub">Take a front-facing photo in good lighting to register or update your face encoding</p>
            </div>
          </div>
        </div>
        <div id="profile-camera-mount"></div>
      </div>
    `;

    mountCameraStudio(main.querySelector("#profile-camera-mount"), {
      actionLabel: "Capture & Register Face",
      onCapture: async (dataUrl, statusEl, _reset, frames) => {
        try {
          const res = await api("/api/student/register-face", {
            method: "POST",
            body: JSON.stringify({ image: dataUrl, images: frames }),
          });
          statusEl.innerHTML = `<div class="banner success"><span>✅</span><span>${escapeHtml(res.message)}</span></div>`;
          showToast(res.message, "success");
          setTimeout(() => renderStudentProfile(main), 900);
        } catch (err) {
          const diags = err.data?.diagnostics || [];
          const diagHtml = diags.length ? `<ul style="margin:6px 0 0 18px;">${diags.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>` : "";
          statusEl.innerHTML = `<div class="banner error"><span>❌</span><div>${escapeHtml(err.message)}${diagHtml}</div></div>`;
        }
      },
    });
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

function getCurrentGPS() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocation is not supported by your browser."));
      return;
    }
    let best = null;
    let settled = false;
    const finish = (watchId) => {
      if (settled) return;
      settled = true;
      if (watchId != null) navigator.geolocation.clearWatch(watchId);
      if (best) {
        resolve({ latitude: best.latitude, longitude: best.longitude, accuracy: best.accuracy });
      }
    };

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        const c = pos.coords;
        if (!best || (c.accuracy != null && (best.accuracy == null || c.accuracy < best.accuracy))) {
          best = c;
        }
        if (c.accuracy != null && c.accuracy <= 20) {
          finish(watchId);
        }
      },
      (err) => {
        if (!best && !settled) {
          settled = true;
          navigator.geolocation.clearWatch(watchId);
          reject(new Error(err.message || "Location permission denied."));
        } else {
          finish(watchId);
        }
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );

    setTimeout(() => {
      if (!settled) {
        if (best) {
          finish(watchId);
        } else {
          navigator.geolocation.clearWatch(watchId);
          navigator.geolocation.getCurrentPosition(
            (pos) => {
              if (!settled) {
                settled = true;
                resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude, accuracy: pos.coords.accuracy });
              }
            },
            (err) => {
              if (!settled) {
                settled = true;
                reject(new Error(err.message || "Location permission denied."));
              }
            },
            { enableHighAccuracy: true, timeout: 8000, maximumAge: 0 }
          );
        }
      }
    }, 4200);
  });
}

async function renderStudentMarkAttendance(main) {
  try {
    const [{ has_face, sessions }, ttData] = await Promise.all([
      api("/api/student/active-sessions"),
      api("/api/student/timetable").catch(() => ({ entries: [] })),
    ]);

    const todayName = getTodayWeekdayName();
    const nowMins = new Date().getHours() * 60 + new Date().getMinutes();
    const todayClasses = (ttData.entries || [])
      .filter((e) => e.day_of_week === todayName)
      .sort((a, b) => parseSlotStartMinutes(a.time_slot) - parseSlotStartMinutes(b.time_slot));

    let classBannerHtml = "";
    const liveCls = todayClasses.find((e) => isSlotLiveNow(e.day_of_week, e.time_slot));
    if (liveCls) {
      classBannerHtml = `<div class="banner success mb-1"><span>🔴</span><span><strong>Ongoing Class Right Now:</strong> ${escapeHtml(liveCls.subject)} (${escapeHtml(liveCls.time_slot)})${liveCls.room ? ` · ${escapeHtml(liveCls.room)}` : ""} — ${escapeHtml(liveCls.teacher_name || liveCls.faculty_name || "")}</span></div>`;
    } else {
      const nextCls = todayClasses.find((e) => parseSlotStartMinutes(e.time_slot) > nowMins);
      if (nextCls) {
        const minsLeft = parseSlotStartMinutes(nextCls.time_slot) - nowMins;
        classBannerHtml = `<div class="banner info mb-1"><span>⏰</span><span><strong>Next Class Today (in ${minsLeft} min):</strong> ${escapeHtml(nextCls.subject)} (${escapeHtml(nextCls.time_slot)})${nextCls.room ? ` · ${escapeHtml(nextCls.room)}` : ""}</span></div>`;
      }
    }

    if (!has_face) {
      main.innerHTML = `${classBannerHtml}
        <div class="banner warning">
          <span>⚠️</span>
          <span>You must register your face in your <strong>Profile</strong> before marking attendance.</span>
        </div>`;
      return;
    }

    if (!sessions.length) {
      main.innerHTML = `${classBannerHtml}
        <div class="banner info">
          <span>📭</span>
          <span>No active sessions available right now. Please check back later.</span>
        </div>`;
      return;
    }

    main.innerHTML = `${classBannerHtml}
      <div class="card stack-md">
        <div class="section-head" style="margin-bottom:0;">
          <div class="section-head-left">
            <div class="section-icon">📋</div>
            <div>
              <h3>Mark Attendance</h3>
              <p class="section-sub">Face verification + hand liveness + PIN + Radar authentication</p>
            </div>
          </div>
        </div>

        <div class="form-grid-2">
          <div class="form-group">
            <label for="mark-session-select">Select Active Session</label>
            <select id="mark-session-select">
              ${sessions
                .map(
                  (s) =>
                    `<option value="${s.id}">${escapeHtml(s.subject)} (${escapeHtml(s.course)} ${escapeHtml(s.year)} ${escapeHtml(s.division)})${s.radar?.enabled ? " 📡" : ""}${s.already_marked ? " — ✅ Marked" : ""}</option>`
                )
                .join("")}
            </select>
          </div>
          <div class="form-group">
            <label for="mark-pin-input">Enter Session PIN</label>
            <div style="display:flex;gap:8px;">
              <input id="mark-pin-input" type="password" placeholder="4-digit PIN" maxlength="8" />
              <button type="button" id="verify-pin-btn" class="btn btn-primary">Verify PIN</button>
            </div>
          </div>
        </div>

        <div id="student-radar-box"></div>
        <div id="mark-step-2" class="stack-md"></div>
      </div>
    `;

    const sessionSelect = main.querySelector("#mark-session-select");
    const pinInput = main.querySelector("#mark-pin-input");
    const verifyBtn = main.querySelector("#verify-pin-btn");
    const radarBox = main.querySelector("#student-radar-box");
    const step2 = main.querySelector("#mark-step-2");

    let studentCoords = null;
    let radarAllowed = true;

    const scanStudentRadar = async () => {
      const selected = sessions.find((s) => s.id === Number(sessionSelect.value));
      if (!selected?.radar?.enabled) {
        radarBox.innerHTML = "";
        radarAllowed = true;
        studentCoords = null;
        return;
      }

      radarAllowed = false;
      const maxR = selected.radar.radius_meters || 100;
      radarBox.innerHTML = `
        <div class="radar-panel" id="stu-radar-panel">
          <div class="radar-scope" id="stu-radar-scope">
            <div class="radar-crosshair"></div>
            <div class="radar-ring"></div>
            <div class="radar-ring inner"></div>
            <div class="radar-sweep"></div>
            <div class="radar-center"></div>
            <div class="radar-blip hidden" id="stu-radar-blip"></div>
          </div>
          <div class="radar-info">
            <div class="radar-info-title">
              <span>📡 Location Radar Active</span>
              <span class="badge badge-radar">Max Radius: ${Math.round(maxR)}m</span>
            </div>
            <div id="stu-radar-status" class="radar-status-row scanning">
              <span>⏳</span><span>Scanning your GPS location...</span>
            </div>
            <div class="radar-dist-bar hidden" id="stu-radar-dist-bar">
              <div class="radar-dist-label" id="stu-radar-dist-label">Distance: --</div>
              <div class="radar-dist-track"><div class="radar-dist-fill" id="stu-radar-dist-fill" style="width:0%"></div></div>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <button type="button" id="rescan-radar-btn" class="btn btn-ghost btn-sm">📍 Scan My Location</button>
              <span id="stu-radar-coords" class="mono" style="font-size:0.74rem;color:var(--text-muted);"></span>
            </div>
            <div id="stu-radar-map" class="radar-map-mini hidden"></div>
          </div>
        </div>
      `;

      const panel = radarBox.querySelector("#stu-radar-panel");
      const scope = radarBox.querySelector("#stu-radar-scope");
      const blip = radarBox.querySelector("#stu-radar-blip");
      const statusEl = radarBox.querySelector("#stu-radar-status");
      const distBar = radarBox.querySelector("#stu-radar-dist-bar");
      const distLabel = radarBox.querySelector("#stu-radar-dist-label");
      const distFill = radarBox.querySelector("#stu-radar-dist-fill");
      radarBox.querySelector("#rescan-radar-btn").addEventListener("click", scanStudentRadar);

      try {
        const pos = await getCurrentGPS();
        studentCoords = { latitude: pos.latitude, longitude: pos.longitude, accuracy: pos.accuracy };
        const check = await api("/api/student/check-radar", {
          method: "POST",
          body: JSON.stringify({
            session_id: selected.id,
            latitude: pos.latitude,
            longitude: pos.longitude,
            accuracy: pos.accuracy,
          }),
        });
        radarAllowed = !!check.allowed;
        const maxRadius = Math.max(1, check.radius_meters || 100);
        const dist = check.distance_meters ?? 0;
        const ratio = Math.min(1, dist / maxRadius);
        const pxOffset = ratio * 42;
        blip.style.left = `${50 + pxOffset * 0.7}%`;
        blip.style.top = `${50 - pxOffset * 0.7}%`;
        blip.classList.remove("hidden", "inside", "outside");
        blip.classList.add(check.allowed ? "inside" : "outside");

        const accText = pos.accuracy ? ` (±${Math.round(pos.accuracy)}m GPS accuracy)` : "";
        distBar.classList.remove("hidden");
        distLabel.textContent = check.distance_meters != null
          ? `${dist}m / ${Math.round(maxRadius)}m allowed${accText}`
          : `GPS Accuracy Issue${accText}`;
        distFill.style.width = `${Math.min(100, Math.round((dist / maxRadius) * 100))}%`;
        distFill.classList.toggle("over", !check.allowed);

        const coordsEl = radarBox.querySelector("#stu-radar-coords");
        if (coordsEl) coordsEl.textContent = `${pos.latitude.toFixed(5)}, ${pos.longitude.toFixed(5)}`;

        const miniMapEl = radarBox.querySelector("#stu-radar-map");
        if (window.L && miniMapEl && check.radar_latitude != null && check.radar_longitude != null) {
          miniMapEl.classList.remove("hidden");
          const m = L.map(miniMapEl).setView([pos.latitude, pos.longitude], 16);
          L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19 }).addTo(m);
          const radCircle = L.circle([check.radar_latitude, check.radar_longitude], {
            radius: maxRadius, color: "#10b981", fillColor: "#10b981", fillOpacity: 0.18,
          }).addTo(m);
          L.circleMarker([pos.latitude, pos.longitude], {
            radius: 7, color: "#fff", weight: 2, fillColor: check.allowed ? "#10b981" : "#ef4444", fillOpacity: 1,
          }).addTo(m).bindPopup("Your detected location").openPopup();
          try {
            m.fitBounds(radCircle.getBounds().extend([pos.latitude, pos.longitude]), { padding: [20, 20], maxZoom: 17 });
          } catch {}
          setTimeout(() => m.invalidateSize(), 150);
        }

        if (check.allowed) {
          panel.classList.remove("blocked");
          scope.classList.remove("blocked");
          statusEl.className = "radar-status-row inside-zone";
          const lowAccNote = pos.accuracy && pos.accuracy > 250 ? ` (Wi-Fi/coarse GPS ±${Math.round(pos.accuracy)}m)` : "";
          statusEl.innerHTML = `<span>✅</span><span>Inside radar zone (${dist}m away). You may mark attendance.${lowAccNote}</span>`;
        } else {
          panel.classList.add("blocked");
          scope.classList.add("blocked");
          statusEl.className = "radar-status-row outside-zone";
          statusEl.innerHTML = `<span>❌</span><span>${escapeHtml(check.message || `Outside radar zone (${dist}m away, max ${Math.round(maxRadius)}m).`)}</span>`;
        }
      } catch (err) {
        panel.classList.add("blocked");
        scope.classList.add("blocked");
        radarAllowed = false;
        statusEl.className = "radar-status-row outside-zone";
        statusEl.innerHTML = `<span>❌</span><span>${escapeHtml(err.message)} Please enable location access and click Scan.</span>`;
      }
    };

    const verifyPinFlow = async () => {
      stopActiveCamera();
      const sessionId = Number(sessionSelect.value);
      const selected = sessions.find((s) => s.id === sessionId);
      const pin = pinInput.value.trim();
      if (!pin) {
        step2.innerHTML = `<div class="banner error">❌ Please enter the 4-digit Session PIN.</div>`;
        return;
      }

      if (selected?.radar?.enabled && !radarAllowed) {
        step2.innerHTML = `<div class="banner error">❌ You must be inside the teacher's Radar zone to mark attendance.</div>`;
        return;
      }

      verifyBtn.disabled = true;
      try {
        const res = await api("/api/student/verify-pin", {
          method: "POST",
          body: JSON.stringify({ session_id: sessionId, pin }),
        });

        if (res.already_marked) {
          step2.innerHTML = `<div class="banner warning">⚠️ Attendance already marked for this session.</div>`;
          return;
        }

        const fingers = res.challenge_fingers;
        step2.innerHTML = `
          <div class="banner info">
            <span>✋</span>
            <span><strong>Liveness Challenge:</strong> Look straight into the camera and hold up <strong>${fingers} finger${fingers > 1 ? "s" : ""}</strong> to verify liveness.</span>
          </div>
          <div id="mark-camera-mount"></div>
        `;

        mountCameraStudio(step2.querySelector("#mark-camera-mount"), {
          actionLabel: "Verify & Mark Attendance",
          onCapture: async (dataUrl, statusEl, _reset, frames) => {
            try {
              const payload = { session_id: sessionId, pin, image: dataUrl, images: frames };
              if (studentCoords) {
                payload.latitude = studentCoords.latitude;
                payload.longitude = studentCoords.longitude;
                if (studentCoords.accuracy != null) payload.accuracy = studentCoords.accuracy;
              }
              const markRes = await api("/api/student/mark-attendance", {
                method: "POST",
                body: JSON.stringify(payload),
              });
              stopActiveCamera();
              showToast(markRes.message, "success");
              if (selected) selected.already_marked = true;
              const opt = sessionSelect.querySelector(`option[value="${sessionId}"]`);
              if (opt && !opt.textContent.includes("Marked")) {
                opt.textContent += " — ✅ Marked";
              }
              pinInput.value = "";
              step2.innerHTML = `
                <div class="banner success">
                  <span>✅</span>
                  <span><strong>${escapeHtml(markRes.message)}</strong> — ${escapeHtml(selected?.subject || "Session")} marked at <span class="mono">${new Date().toLocaleTimeString()}</span>.</span>
                </div>
                <div style="display:flex;gap:10px;flex-wrap:wrap;">
                  <button type="button" id="goto-view-att-btn" class="btn btn-emerald">📊 View My Attendance</button>
                </div>
              `;
              step2.querySelector("#goto-view-att-btn")?.addEventListener("click", () => navigateTo("student-view"));
            } catch (err) {
              statusEl.innerHTML = `<div class="banner error"><span>❌</span><span>${escapeHtml(err.message)}</span></div>`;
            }
          },
        });
      } catch (err) {
        step2.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
      } finally {
        verifyBtn.disabled = false;
      }
    };

    verifyBtn.addEventListener("click", verifyPinFlow);
    pinInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") verifyPinFlow();
    });
    sessionSelect.addEventListener("change", () => {
      stopActiveCamera();
      step2.innerHTML = "";
      scanStudentRadar();
    });
    scanStudentRadar();
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderStudentAttendanceView(main) {
  try {
    const [{ records, subject_summary = [] }] = await Promise.all([api("/api/student/attendance")]);
    if (!records.length && !subject_summary.length) {
      main.innerHTML = `<div class="banner info"><span>📭</span><span>No attendance records found yet.</span></div>`;
      return;
    }

    const parsed = records.map((r) => {
      const dt = String(r.mark_time || "");
      const [dPart, tPart] = dt.includes("T") ? dt.split("T") : dt.split(" ");
      return {
        Subject: r.subject || "",
        Course: r.course || "",
        Date: dPart || "",
        Time: (tPart || "").slice(0, 8),
        Status: r.verification_status || "",
      };
    });

    const subjects = ["All Subjects", ...new Set(parsed.map((r) => r.Subject))];
    const dates = ["All Dates", ...[...new Set(parsed.map((r) => r.Date))].sort().reverse()];

    main.innerHTML = `
      <div class="card mb-1">
        <div class="form-grid-2">
          <div class="form-group">
            <label for="stu-sub-filter">Filter by Subject</label>
            <select id="stu-sub-filter">${subjects.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("")}</select>
          </div>
          <div class="form-group">
            <label for="stu-date-filter">Filter by Date</label>
            <select id="stu-date-filter">${dates.map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`).join("")}</select>
          </div>
        </div>
      </div>

      <div id="stu-kpi-grid" class="kpi-grid mt-1"></div>

      ${
        subject_summary.length
          ? `<div class="card mb-1">
              <div class="section-head" style="margin-bottom:0.9rem;">
                <h3>📚 Subject-Wise Attendance (Present / Conducted)</h3>
                <span class="badge badge-blue">75% Minimum</span>
              </div>
              <div class="tt-today-grid">
                ${subject_summary
                  .map((s) => {
                    const low = s.conducted > 0 && s.percentage < 75;
                    return `
                    <div class="tt-slot-card ${low ? "" : "today"}" style="border-left-color:${low ? "var(--red)" : "var(--emerald)"};">
                      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                        <strong>${escapeHtml(s.subject)}</strong>
                        <span class="badge ${low ? "badge-red" : "badge-emerald"}">${s.percentage}%</span>
                      </div>
                      <div class="mono" style="font-size:0.8rem;color:var(--text-secondary);">
                        Attended: <strong>${s.attended}</strong> / ${s.conducted} conducted
                      </div>
                      <div class="progress-bar"><div class="progress-fill" style="width:${Math.min(100, s.percentage)}%;background:${low ? "var(--red)" : "var(--emerald)"};"></div></div>
                    </div>`;
                  })
                  .join("")}
              </div>
            </div>`
          : ""
      }

      <div class="charts-grid">
        <div class="card chart-card">
          <div class="chart-title">Classes per Subject</div>
          <div class="chart-box"><canvas id="stu-bar-chart"></canvas></div>
        </div>
        <div class="card chart-card">
          <div class="chart-title">Attendance Distribution</div>
          <div class="chart-box"><canvas id="stu-pie-chart"></canvas></div>
        </div>
      </div>

      <div class="card">
        <div class="section-head">
          <h3>Attendance Records</h3>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <div class="chip-row" style="margin-top:0;">
              <button type="button" id="stu-view-cal" class="chip active">📅 Calendar</button>
              <button type="button" id="stu-view-tbl" class="chip">📋 Table</button>
            </div>
            <button id="stu-leave-btn" type="button" class="btn btn-ghost btn-sm">📝 Leave / Medical Note</button>
            <button id="stu-csv-btn" class="btn btn-emerald btn-sm">📥 Download Attendance (CSV)</button>
          </div>
        </div>
        <div id="stu-calendar-wrap"></div>
        <div id="stu-table-wrap" class="table-wrap hidden"></div>
      </div>
    `;

    const subSel = main.querySelector("#stu-sub-filter");
    const dateSel = main.querySelector("#stu-date-filter");
    const calBtn = main.querySelector("#stu-view-cal");
    const tblBtn = main.querySelector("#stu-view-tbl");
    const calWrap = main.querySelector("#stu-calendar-wrap");
    const tableWrap = main.querySelector("#stu-table-wrap");

    let viewMode = "calendar";
    const latestDateStr = parsed.map((r) => r.Date).filter(Boolean).sort().reverse()[0];
    const initDt = latestDateStr ? new Date(latestDateStr + "T00:00:00") : new Date();
    let calYear = initDt.getFullYear();
    let calMonth = initDt.getMonth();
    let selectedCalDate = latestDateStr || new Date().toISOString().slice(0, 10);

    const setViewMode = (mode) => {
      viewMode = mode;
      calBtn.classList.toggle("active", mode === "calendar");
      tblBtn.classList.toggle("active", mode === "table");
      calWrap.classList.toggle("hidden", mode !== "calendar");
      tableWrap.classList.toggle("hidden", mode !== "table");
    };
    calBtn.addEventListener("click", () => setViewMode("calendar"));
    tblBtn.addEventListener("click", () => setViewMode("table"));

    const renderCalendar = (filtered) => {
      const byDate = {};
      filtered.forEach((r) => {
        if (!r.Date) return;
        if (!byDate[r.Date]) byDate[r.Date] = [];
        byDate[r.Date].push(r);
      });

      const monthNames = [
        "January", "February", "March", "April", "May", "June",
        "July", "August", "September", "October", "November", "December",
      ];
      const firstDow = new Date(calYear, calMonth, 1).getDay();
      const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
      const pad2 = (n) => String(n).padStart(2, "0");

      let cellsHtml = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
        .map((d) => `<div class="cal-dow">${d}</div>`)
        .join("");

      for (let i = 0; i < firstDow; i++) {
        cellsHtml += `<div class="cal-day empty"></div>`;
      }

      for (let day = 1; day <= daysInMonth; day++) {
        const dateKey = `${calYear}-${pad2(calMonth + 1)}-${pad2(day)}`;
        const recs = byDate[dateKey] || [];
        const hasPresent = recs.length > 0;
        const isSel = selectedCalDate === dateKey;
        cellsHtml += `
          <div class="cal-day${hasPresent ? " has-present" : ""}${isSel ? " selected" : ""}" data-date="${dateKey}">
            <span class="cal-day-num">${day}</span>
            ${hasPresent ? `<span class="cal-count-pill">${recs.length} ✓</span>` : ""}
          </div>`;
      }

      const dayRecs = byDate[selectedCalDate] || [];
      calWrap.innerHTML = `
        <div class="cal-toolbar">
          <div style="display:flex;align-items:center;gap:8px;">
            <button type="button" id="cal-prev" class="btn btn-ghost btn-sm">◀ Prev</button>
            <span class="cal-month-title">${monthNames[calMonth]} ${calYear}</span>
            <button type="button" id="cal-next" class="btn btn-ghost btn-sm">Next ▶</button>
          </div>
          <span style="font-size:0.8rem;color:var(--text-secondary);">Click any highlighted date to inspect classes</span>
        </div>
        <div class="cal-grid">${cellsHtml}</div>
        <div class="cal-day-details">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.65rem;">
            <strong>📅 ${escapeHtml(selectedCalDate)}</strong>
            <span class="badge ${dayRecs.length ? "badge-emerald" : "badge-slate"}">${dayRecs.length} record(s)</span>
          </div>
          ${
            dayRecs.length
              ? `<div class="table-wrap">
                  <table>
                    <thead><tr><th>Subject</th><th>Course</th><th>Time</th><th>Status</th></tr></thead>
                    <tbody>
                      ${dayRecs
                        .map(
                          (r) => `<tr>
                            <td><strong>${escapeHtml(r.Subject)}</strong></td>
                            <td>${escapeHtml(r.Course)}</td>
                            <td class="mono">${escapeHtml(r.Time)}</td>
                            <td><span class="badge ${r.Status === "face_verified" ? "badge-emerald" : "badge-slate"}">${escapeHtml(r.Status)}</span></td>
                          </tr>`
                        )
                        .join("")}
                    </tbody>
                  </table>
                </div>`
              : `<p style="font-size:0.86rem;color:var(--text-secondary);">No attendance records on this date.</p>`
          }
        </div>
      `;

      calWrap.querySelector("#cal-prev").addEventListener("click", () => {
        calMonth -= 1;
        if (calMonth < 0) {
          calMonth = 11;
          calYear -= 1;
        }
        renderCalendar(filtered);
      });
      calWrap.querySelector("#cal-next").addEventListener("click", () => {
        calMonth += 1;
        if (calMonth > 11) {
          calMonth = 0;
          calYear += 1;
        }
        renderCalendar(filtered);
      });
      calWrap.querySelectorAll(".cal-day:not(.empty)").forEach((el) => {
        el.addEventListener("click", () => {
          selectedCalDate = el.dataset.date;
          renderCalendar(filtered);
        });
      });
    };

    const updateView = () => {
      clearChartsAndTimers();
      const sVal = subSel.value;
      const dVal = dateSel.value;
      const filtered = parsed.filter(
        (r) => (sVal === "All Subjects" || r.Subject === sVal) && (dVal === "All Dates" || r.Date === dVal)
      );

      const total = filtered.length;
      const present = filtered.filter((r) => r.Status === "face_verified").length;
      const absent = total - present;
      const pct = total > 0 ? (present / total) * 100 : 0;
      const pctColor = pct >= 75 ? "green" : pct >= 50 ? "orange" : "red";

      main.querySelector("#stu-kpi-grid").innerHTML = `
        <div class="stat-card"><div class="stat-top"><div class="stat-icon blue">📚</div></div><div class="stat-value">${total}</div><div class="stat-label">Total Classes</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon green">✅</div></div><div class="stat-value">${present}</div><div class="stat-label">Present</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon orange">❌</div></div><div class="stat-value">${absent}</div><div class="stat-label">Absent</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon ${pctColor}">📈</div></div><div class="stat-value">${pct.toFixed(1)}%</div><div class="stat-label">Attendance</div></div>
      `;

      renderCalendar(filtered);

      if (!filtered.length) {
        tableWrap.innerHTML = `<div style="padding:1.25rem;color:var(--text-secondary);">No records match your filters.</div>`;
      } else {
        tableWrap.innerHTML = `
          <table>
            <thead><tr><th>Subject</th><th>Course</th><th>Date</th><th>Time</th><th>Status</th></tr></thead>
            <tbody>
              ${filtered
                .map(
                  (r) => `<tr>
                    <td><strong>${escapeHtml(r.Subject)}</strong></td>
                    <td>${escapeHtml(r.Course)}</td>
                    <td class="mono">${escapeHtml(r.Date)}</td>
                    <td class="mono">${escapeHtml(r.Time)}</td>
                    <td><span class="badge ${r.Status === "face_verified" ? "badge-emerald" : "badge-slate"}">${escapeHtml(r.Status)}</span></td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>`;
      }

      const colors = getChartColors();
      const subCounts = {};
      filtered.forEach((r) => {
        subCounts[r.Subject] = (subCounts[r.Subject] || 0) + 1;
      });

      state.chartInstances.push(
        new Chart(main.querySelector("#stu-bar-chart"), {
          type: "bar",
          data: {
            labels: Object.keys(subCounts),
            datasets: [{ label: "Classes", data: Object.values(subCounts), backgroundColor: colors.palette[0], borderRadius: 6 }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              x: { ticks: { color: colors.text }, grid: { color: colors.grid } },
              y: { ticks: { color: colors.text, precision: 0 }, grid: { color: colors.grid }, beginAtZero: true },
            },
          },
        })
      );

      state.chartInstances.push(
        new Chart(main.querySelector("#stu-pie-chart"), {
          type: "doughnut",
          data: {
            labels: ["Present", "Absent"],
            datasets: [{ data: [present, absent], backgroundColor: ["#10b981", "#ef4444"], borderWidth: 0 }],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: "62%",
            plugins: { legend: { position: "bottom", labels: { color: colors.text } } },
          },
        })
      );
    };

    subSel.addEventListener("change", updateView);
    dateSel.addEventListener("change", updateView);
    main.querySelector("#stu-leave-btn")?.addEventListener("click", async () => {
      const subOpts = [...new Set([...subject_summary.map((s) => s.subject), ...parsed.map((r) => r.Subject)])];
      openModal(
        "📝 Leave / Medical Note",
        "Submit a leave request for a missed class or view past requests",
        `
          <form id="stu-leave-form" class="form-stack">
            <div class="form-grid-2">
              <div class="form-group">
                <label>Subject</label>
                <input id="sl-sub" list="sl-sub-list" placeholder="e.g., Gen AI" required />
                <datalist id="sl-sub-list">${subOpts.map((s) => `<option value="${escapeHtml(s)}">`).join("")}</datalist>
              </div>
              <div class="form-group"><label>Date</label><input id="sl-date" type="date" value="${new Date().toISOString().slice(0, 10)}" required /></div>
            </div>
            <div class="form-group"><label>Reason / Medical Note</label><input id="sl-reason" placeholder="e.g., Medical appointment / fever" required /></div>
            <button type="submit" class="btn btn-primary btn-full">📤 Submit Request</button>
          </form>
          <div id="sl-list" class="mt-1">Loading past requests...</div>
        `
      );
      const loadReqs = async () => {
        try {
          const res = await api("/api/student/leave-requests");
          const listEl = document.getElementById("sl-list");
          if (!listEl) return;
          listEl.innerHTML = res.requests.length
            ? `<div class="table-wrap"><table>
                <thead><tr><th>Date</th><th>Subject</th><th>Reason</th><th>Status</th></tr></thead>
                <tbody>${res.requests.map((r) => `<tr>
                  <td class="mono">${escapeHtml(r.leave_date)}</td>
                  <td><strong>${escapeHtml(r.subject)}</strong></td>
                  <td>${escapeHtml(r.reason)}</td>
                  <td><span class="badge ${r.status === "Approved" ? "badge-emerald" : r.status === "Rejected" ? "badge-red" : "badge-amber"}">${escapeHtml(r.status)}</span></td>
                </tr>`).join("")}</tbody>
              </table></div>`
            : `<p style="font-size:0.85rem;color:var(--text-secondary);">No leave requests submitted yet.</p>`;
        } catch {}
      };
      loadReqs();
      document.getElementById("stu-leave-form").addEventListener("submit", async (e) => {
        e.preventDefault();
        try {
          const res = await api("/api/student/leave-requests", {
            method: "POST",
            body: JSON.stringify({
              subject: document.getElementById("sl-sub").value,
              leave_date: document.getElementById("sl-date").value,
              reason: document.getElementById("sl-reason").value,
            }),
          });
          showToast(res.message, "success");
          document.getElementById("sl-reason").value = "";
          loadReqs();
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });
    main.querySelector("#stu-csv-btn").addEventListener("click", () => {
      downloadCSV(parsed, ["Subject", "Course", "Date", "Time", "Status"], "attendance.csv");
    });

    updateView();
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

// ═══════════════════════════════════════════════════════════════
// TEACHER PORTAL
// ═══════════════════════════════════════════════════════════════

async function renderTeacherStartSession(main) {
  try {
    const { assignments } = await api("/api/teacher/assignments");
    if (!assignments.length) {
      main.innerHTML = `<div class="banner warning"><span>⚠️</span><span>No course assignments found. Contact the administrator to assign courses.</span></div>`;
      return;
    }

    main.innerHTML = `
      <div class="card stack-md" style="max-width:720px;">
        <div class="section-head" style="margin-bottom:0;">
          <div class="section-head-left">
            <div class="section-icon">🚀</div>
            <div>
              <h3>Start Attendance Session</h3>
              <p class="section-sub">Create a new live session for your assigned class</p>
            </div>
          </div>
        </div>

        <form id="start-session-form" class="form-stack">
          <div class="form-group">
            <label for="teach-course-select">Select Course</label>
            <select id="teach-course-select">
              ${assignments
                .map((a, idx) => {
                  const pf = state.prefillSession;
                  const match = pf && a.course === pf.course && a.year === pf.year && a.division === pf.division && a.subject.toLowerCase() === (pf.subject || "").toLowerCase();
                  return `<option value="${idx}" ${match ? "selected" : ""}>${escapeHtml(a.subject)} - ${escapeHtml(a.course)} (${escapeHtml(a.year)} ${escapeHtml(a.division)})</option>`;
                })
                .join("")}
            </select>
          </div>

          <div class="form-group">
            <label for="teach-duration">Session Duration (minutes)</label>
            <input id="teach-duration" type="number" min="1" max="180" value="5" />
            <div class="chip-row">
              ${[5, 10, 15, 30, 60].map((m) => `<button type="button" class="chip dur-chip" data-min="${m}">${m} min</button>`).join("")}
            </div>
          </div>

          <div class="toggle-row">
            <div>
              <strong>📡 Enable Location Radar (Geofence)</strong>
              <div style="font-size:0.8rem;color:var(--text-secondary);margin-top:2px;">Restrict attendance to students physically within the selected radius</div>
            </div>
            <label class="switch">
              <input type="checkbox" id="teach-radar-toggle" />
              <span class="switch-slider"></span>
            </label>
          </div>

          <div id="teach-radar-config" class="radar-config-box hidden">
            <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
              <strong style="font-size:0.9rem;">📍 Radar Center &amp; Radius (Click map or use GPS)</strong>
              <button type="button" id="teach-gps-btn" class="btn btn-ghost btn-sm">📍 Use My Current Location</button>
            </div>
            <div class="preset-bar">
              <select id="teach-preset-sel"><option value="">-- Load Saved Classroom Preset --</option></select>
              <button type="button" id="teach-save-preset-btn" class="btn btn-ghost btn-sm">💾 Save Preset</button>
            </div>
            <div id="teach-radar-map" class="radar-map-box"></div>
            <div class="form-grid-3">
              <div class="form-group"><label>Latitude</label><input id="teach-radar-lat" type="number" step="any" placeholder="e.g., 18.5204" /></div>
              <div class="form-group"><label>Longitude</label><input id="teach-radar-lon" type="number" step="any" placeholder="e.g., 73.8567" /></div>
              <div class="form-group">
                <label>Radius (meters)</label>
                <input id="teach-radar-radius" type="number" min="10" max="5000" value="100" />
              </div>
            </div>
            <div class="chip-row">
              ${[50, 100, 200, 500].map((r) => `<button type="button" class="chip rad-chip${r === 100 ? " active" : ""}" data-rad="${r}">${r}m</button>`).join("")}
            </div>
          </div>

          <button type="submit" class="btn btn-primary btn-full">🚀 Start Session</button>
        </form>

        <div id="session-created-box"></div>
      </div>
    `;

    const durInput = main.querySelector("#teach-duration");
    state.prefillSession = null;
    main.querySelectorAll(".dur-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        durInput.value = chip.dataset.min;
      });
    });

    const radarToggle = main.querySelector("#teach-radar-toggle");
    const radarConfig = main.querySelector("#teach-radar-config");
    const latInput = main.querySelector("#teach-radar-lat");
    const lonInput = main.querySelector("#teach-radar-lon");
    const radInput = main.querySelector("#teach-radar-radius");
    const presetSel = main.querySelector("#teach-preset-sel");
    let mapPicker = null;
    let presetsCache = [];

    // Inject a delete-preset button next to the preset selector
    const presetDelBtn = document.createElement("button");
    presetDelBtn.type = "button";
    presetDelBtn.className = "btn btn-danger-soft btn-sm";
    presetDelBtn.style.cssText = "margin-top:4px;";
    presetDelBtn.textContent = "🗑️ Delete Preset";
    presetDelBtn.style.display = "none";
    presetSel.parentElement.appendChild(presetDelBtn);

    const loadPresets = async () => {
      try {
        const res = await api("/api/teacher/radar-presets");
        presetsCache = res.presets || [];
        presetSel.innerHTML = `<option value="">-- Load Saved Classroom Preset --</option>` +
          presetsCache.map((p) => `<option value="${p.id}">${escapeHtml(p.name)} (${Math.round(p.radius_meters)}m)</option>`).join("");
        presetDelBtn.style.display = "none";
      } catch {}
    };
    loadPresets();

    presetSel.addEventListener("change", () => {
      const p = presetsCache.find((x) => String(x.id) === presetSel.value);
      if (p) {
        latInput.value = Number(p.latitude).toFixed(6);
        lonInput.value = Number(p.longitude).toFixed(6);
        radInput.value = Math.round(p.radius_meters);
        if (mapPicker) mapPicker.syncFromInputs(true);
        presetDelBtn.style.display = "inline-flex";
      } else {
        presetDelBtn.style.display = "none";
      }
    });

    presetDelBtn.addEventListener("click", async () => {
      const p = presetsCache.find((x) => String(x.id) === presetSel.value);
      if (!p) return;
      if (!window.confirm(`Delete preset "${p.name}"?`)) return;
      try {
        await api(`/api/teacher/radar-presets?id=${p.id}`, { method: "DELETE" });
        showToast("Preset deleted", "success");
        loadPresets();
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    main.querySelector("#teach-save-preset-btn").addEventListener("click", async () => {
      if (!latInput.value || !lonInput.value) {
        showToast("Capture or pick coordinates first", "warning");
        return;
      }
      const name = window.prompt("Enter classroom preset name (e.g., Lab 101):");
      if (!name || !name.trim()) return;
      try {
        const res = await api("/api/teacher/radar-presets", {
          method: "POST",
          body: JSON.stringify({
            name: name.trim(),
            latitude: Number(latInput.value),
            longitude: Number(lonInput.value),
            radius_meters: Number(radInput.value || 100),
          }),
        });
        showToast(res.message, "success");
        loadPresets();
      } catch (err) {
        showToast(err.message, "error");
      }
    });

    const radChips = main.querySelectorAll(".rad-chip");
    const lastRadarKey = `att_last_radar_${state.user?.id || "t"}`;
    try {
      const savedRad = JSON.parse(localStorage.getItem(lastRadarKey) || "null");
      if (savedRad && savedRad.lat && savedRad.lon) {
        latInput.value = savedRad.lat;
        lonInput.value = savedRad.lon;
        if (savedRad.radius) radInput.value = savedRad.radius;
      }
    } catch {}
    radChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        radInput.value = chip.dataset.rad;
        radChips.forEach((c) => c.classList.toggle("active", c === chip));
        if (mapPicker) mapPicker.syncFromInputs(false);
      });
    });

    const captureTeacherGPS = async () => {
      try {
        const pos = await getCurrentGPS();
        latInput.value = pos.latitude.toFixed(6);
        lonInput.value = pos.longitude.toFixed(6);
        if (mapPicker) mapPicker.syncFromInputs(true);
        showToast("Location captured!", "success");
      } catch (err) {
        showToast(err.message, "warning");
      }
    };

    main.querySelector("#teach-gps-btn").addEventListener("click", captureTeacherGPS);
    radarToggle.addEventListener("change", () => {
      radarConfig.classList.toggle("hidden", !radarToggle.checked);
      if (radarToggle.checked) {
        if (!mapPicker) {
          mapPicker = mountRadarMapPicker(main.querySelector("#teach-radar-map"), { latInput, lonInput, radInput });
        } else {
          setTimeout(() => mapPicker.map.invalidateSize(), 150);
        }
        if (!latInput.value) captureTeacherGPS();
      }
    });

    main.querySelector("#start-session-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const idx = Number(main.querySelector("#teach-course-select").value);
      const a = assignments[idx];
      const duration = Number(durInput.value);
      const radarEnabled = radarToggle.checked;

      try {
        const payload = {
          course: a.course,
          year: a.year,
          division: a.division,
          subject: a.subject,
          duration_minutes: duration,
          radar_enabled: radarEnabled,
        };
        if (radarEnabled) {
          if (!latInput.value || !lonInput.value) {
            showToast("Please capture or enter radar coordinates", "error");
            return;
          }
          payload.radar_lat = Number(latInput.value);
          payload.radar_lon = Number(lonInput.value);
          payload.radar_radius = Number(radInput.value || 100);
          localStorage.setItem(lastRadarKey, JSON.stringify({
            lat: latInput.value,
            lon: lonInput.value,
            radius: radInput.value || 100,
          }));
        }

        const res = await api("/api/teacher/sessions", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        showToast("Session started successfully!", "success");
        const radarInfo = res.radar?.enabled
          ? `<div class="banner info mt-1"><span>📡</span><span><strong>Radar Active:</strong> ${Math.round(res.radar.radius_meters)}m radius centered at <span class="mono">(${res.radar.latitude?.toFixed(4)}, ${res.radar.longitude?.toFixed(4)})</span></span></div>`
          : "";
        main.querySelector("#session-created-box").innerHTML = `
          <div class="banner success"><span>✅</span><span>Session started successfully! Share the PIN below with your students.</span></div>
          ${radarInfo}
          <div class="pin-showcase">
            <div class="pin-box">
              <div class="stat-label">Session ID</div>
              <div class="pin-val" style="color:var(--blue);">${escapeHtml(res.session_id)}</div>
            </div>
            <div class="pin-box">
              <div class="stat-label">Session PIN</div>
              <div class="pin-val">${escapeHtml(res.session_pin)}</div>
            </div>
          </div>
        `;
      } catch (err) {
        showToast(err.message, "error");
      }
    });
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderTeacherActiveSessions(main) {
  try {
    const { sessions } = await api("/api/teacher/sessions?limit=20&with_summary=0");
    const active = sessions.filter((s) => s.status === "active");

    if (!active.length) {
      main.innerHTML = `<div class="banner info"><span>📭</span><span>No active sessions running right now.</span></div>`;
      return;
    }

    main.innerHTML = `<div class="session-list">${active
      .map(
        (s) => {
          const rOn = s.radar?.enabled;
          return `
        <div class="card session-item${rOn ? " radar-on" : ""}">
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;flex-wrap:wrap;">
              <strong style="font-size:1.08rem;">${escapeHtml(s.subject)}</strong>
              <span class="badge badge-emerald">● LIVE</span>
              ${rOn ? `<span class="badge badge-radar">📡 RADAR ${Math.round(s.radar.radius_meters)}m</span>` : `<span class="badge badge-slate">Radar Off</span>`}
            </div>
            <div style="font-size:0.86rem;color:var(--text-secondary);line-height:1.6;">
              🎓 ${escapeHtml(s.course)} — ${escapeHtml(s.year)} ${escapeHtml(s.division)}<br/>
              🕒 Started: <span class="mono">${escapeHtml(s.start_time)}</span><br/>
              🔑 PIN: <strong class="mono" style="color:var(--blue);font-size:1rem;">${escapeHtml(s.session_pin)}</strong>
              ${s.remaining ? ` · ⏱️ <span class="mono countdown-el" data-sec="${s.remaining.seconds_remaining}">${escapeHtml(s.remaining.formatted_time)}</span>` : ""}
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn btn-ghost btn-sm live-monitor-btn" data-id="${s.id}" data-sub="${escapeHtml(s.subject)}">📊 Live Monitor</button>
            <button class="btn btn-ghost btn-sm extend-btn" data-id="${s.id}" data-min="5">+5m</button>
            <button class="btn btn-ghost btn-sm extend-btn" data-id="${s.id}" data-min="10">+10m</button>
            ${
              rOn
                ? `<button class="btn btn-ghost btn-sm stop-radar-btn" data-id="${s.id}">🛑 Stop Radar</button>`
                : `<button class="btn btn-primary btn-sm start-radar-btn" data-id="${s.id}">📡 Start Radar</button>`
            }
            <button class="btn btn-danger btn-sm end-session-btn" data-id="${s.id}">⏹ End Session</button>
          </div>
        </div>`;
        }
      )
      .join("")}</div>`;

    const timerId = setInterval(() => {
      main.querySelectorAll(".countdown-el").forEach((el) => {
        let sec = Number(el.dataset.sec || 0);
        if (sec > 0) sec -= 1;
        el.dataset.sec = sec;
        const h = String(Math.floor(sec / 3600)).padStart(2, "0");
        const m = String(Math.floor((sec % 3600) / 60)).padStart(2, "0");
        const s = String(sec % 60).padStart(2, "0");
        el.textContent = `${h}:${m}:${s}`;
      });
    }, 1000);
    state.countdownTimers.push(timerId);

    main.querySelectorAll(".live-monitor-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sid = btn.dataset.id;
        const sub = btn.dataset.sub;
        openModal(`📊 Live Monitor — ${sub}`, "Auto-refreshes every 4 seconds", `<div id="live-mon-body">Loading live feed...</div>`);

        const refreshLive = async () => {
          const bodyEl = document.getElementById("live-mon-body");
          if (!bodyEl) return;
          try {
            const data = await api(`/api/teacher/sessions/${sid}/live`);
            const sum = data.summary || { total: 0, attended: 0, absent: 0 };
            const pings = data.pings || [];
            const marked = data.marked || [];
            bodyEl.innerHTML = `
              <div class="kpi-grid" style="margin-bottom:1rem;">
                <div class="stat-card"><div class="stat-value">${sum.total}</div><div class="stat-label">Expected</div></div>
                <div class="stat-card"><div class="stat-value" style="color:var(--emerald);">${sum.attended}</div><div class="stat-label">Marked Present</div></div>
                <div class="stat-card"><div class="stat-value" style="color:var(--blue);">${pings.filter((p) => p.allowed).length}</div><div class="stat-label">Inside Radar</div></div>
                <div class="stat-card"><div class="stat-value" style="color:var(--red);">${pings.filter((p) => !p.allowed).length}</div><div class="stat-label">Outside Radar</div></div>
              </div>
              <h4 style="margin-bottom:8px;">📡 Recent Radar Pings</h4>
              ${pings.length ? `
                <div class="table-wrap" style="margin-bottom:1rem;">
                  <table>
                    <thead><tr><th>Roll No</th><th>Name</th><th>Distance</th><th>Zone Status</th></tr></thead>
                    <tbody>
                      ${pings.map((p) => `<tr>
                        <td class="mono">${escapeHtml(p.roll_number)}</td>
                        <td>${escapeHtml(p.name)}</td>
                        <td class="mono">${p.distance_meters ?? "--"}m</td>
                        <td><span class="badge ${p.allowed ? "badge-emerald" : "badge-red"}">${p.allowed ? "Inside" : "Outside"}</span></td>
                      </tr>`).join("")}
                    </tbody>
                  </table>
                </div>` : `<p style="color:var(--text-secondary);font-size:0.86rem;margin-bottom:1rem;">No radar scans recorded yet.</p>`}
              <h4 style="margin-bottom:8px;">✅ Marked Attendance (${marked.length})</h4>
              ${marked.length ? `
                <div class="table-wrap" style="margin-bottom:1rem;">
                  <table>
                    <thead><tr><th>Roll No</th><th>Name</th><th>Time</th></tr></thead>
                    <tbody>
                      ${marked.map((m) => `<tr>
                        <td class="mono">${escapeHtml(m.roll_number)}</td>
                        <td>${escapeHtml(m.name)}</td>
                        <td class="mono">${escapeHtml(m.mark_time || "")}</td>
                      </tr>`).join("")}
                    </tbody>
                  </table>
                </div>` : `<p style="color:var(--text-secondary);font-size:0.86rem;margin-bottom:1rem;">No students have marked attendance yet.</p>`}
              <h4 style="margin-bottom:8px;">⏳ Not Marked Yet (${(data.absent_students || []).length})</h4>
              ${(data.absent_students || []).length ? `
                <div class="table-wrap">
                  <table>
                    <thead><tr><th>Roll No</th><th>Name</th><th>Manual Override</th></tr></thead>
                    <tbody>
                      ${data.absent_students.map((a) => `<tr>
                        <td class="mono">${escapeHtml(a.roll_number)}</td>
                        <td>${escapeHtml(a.name)}</td>
                        <td><button type="button" class="btn btn-emerald btn-sm live-man-mark" data-roll="${escapeHtml(a.roll_number)}">✅ Mark Present</button></td>
                      </tr>`).join("")}
                    </tbody>
                  </table>
                </div>` : `<p style="color:var(--emerald);font-size:0.86rem;">All expected students are marked present!</p>`}
            `;
            bodyEl.querySelectorAll(".live-man-mark").forEach((mb) => {
              mb.addEventListener("click", async () => {
                mb.disabled = true;
                try {
                  const res = await api(`/api/teacher/sessions/${sid}/manual-mark`, {
                    method: "POST",
                    body: JSON.stringify({ roll_number: mb.dataset.roll }),
                  });
                  showToast(res.message, "success");
                  refreshLive();
                } catch (err) {
                  showToast(err.message, "error");
                  mb.disabled = false;
                }
              });
            });
          } catch {}
        };

        refreshLive();
        if (state.liveMonitorTimer) clearInterval(state.liveMonitorTimer);
        state.liveMonitorTimer = setInterval(refreshLive, 4000);
      });
    });

    main.querySelectorAll(".extend-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        try {
          const res = await api(`/api/teacher/sessions/${btn.dataset.id}/extend`, {
            method: "POST",
            body: JSON.stringify({ minutes: Number(btn.dataset.min) }),
          });
          showToast(res.message, "success");
          renderTeacherActiveSessions(main);
        } catch (err) {
          showToast(err.message, "error");
        }
      });
    });

    main.querySelectorAll(".end-session-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/teacher/sessions/${btn.dataset.id}/end`, { method: "POST" });
        showToast("Session ended", "success");
        renderTeacherActiveSessions(main);
      });
    });

    main.querySelectorAll(".stop-radar-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/teacher/sessions/${btn.dataset.id}/radar`, {
          method: "POST",
          body: JSON.stringify({ enabled: false }),
        });
        showToast("Radar stopped", "success");
        renderTeacherActiveSessions(main);
      });
    });

    main.querySelectorAll(".start-radar-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const sid = btn.dataset.id;
        openModal(
          "📡 Start Location Radar",
          "Click the map or use GPS to set the classroom center and radius",
          `
            <div class="form-stack">
              <div style="display:flex;justify-content:flex-end;">
                <button type="button" id="m-gps-btn" class="btn btn-ghost btn-sm">📍 Use My Current Location</button>
              </div>
              <div id="m-radar-map" class="radar-map-box"></div>
              <div class="form-grid-3">
                <div class="form-group"><label>Latitude</label><input id="m-rad-lat" type="number" step="any" placeholder="18.5204" /></div>
                <div class="form-group"><label>Longitude</label><input id="m-rad-lon" type="number" step="any" placeholder="73.8567" /></div>
                <div class="form-group"><label>Radius (m)</label><input id="m-rad-radius" type="number" min="10" max="5000" value="100" /></div>
              </div>
              <button type="button" id="m-rad-save" class="btn btn-primary btn-full">📡 Activate Radar</button>
            </div>
          `
        );

        const latEl = document.getElementById("m-rad-lat");
        const lonEl = document.getElementById("m-rad-lon");
        const radEl = document.getElementById("m-rad-radius");
        const mPicker = mountRadarMapPicker(document.getElementById("m-radar-map"), { latInput: latEl, lonInput: lonEl, radInput: radEl });
        const grabGps = async () => {
          try {
            const p = await getCurrentGPS();
            latEl.value = p.latitude.toFixed(6);
            lonEl.value = p.longitude.toFixed(6);
            if (mPicker) mPicker.syncFromInputs(true);
          } catch (err) {
            showToast(err.message, "warning");
          }
        };
        document.getElementById("m-gps-btn").addEventListener("click", grabGps);
        grabGps();

        document.getElementById("m-rad-save").addEventListener("click", async () => {
          if (!latEl.value || !lonEl.value) {
            showToast("Please enter or capture coordinates", "error");
            return;
          }
          await api(`/api/teacher/sessions/${sid}/radar`, {
            method: "POST",
            body: JSON.stringify({
              enabled: true,
              latitude: Number(latEl.value),
              longitude: Number(lonEl.value),
              radius_meters: Number(radEl.value || 100),
            }),
          });
          closeModal();
          showToast("Radar activated!", "success");
          renderTeacherActiveSessions(main);
        });
      });
    });
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderTeacherAttendanceView(main) {
  try {
    const [{ sessions }, leaveData] = await Promise.all([
      api("/api/teacher/sessions?limit=50&with_summary=1"),
      api("/api/teacher/leave-requests").catch(() => ({ requests: [] })),
    ]);
    const pendingLeaves = (leaveData.requests || []).filter((r) => r.status === "Pending").length;
    if (!sessions.length) {
      main.innerHTML = `<div class="banner info"><span>📭</span><span>No sessions yet.</span></div>`;
      return;
    }

    const totalSessions = sessions.length;
    const activeCount = sessions.filter((s) => s.status === "active").length;
    let sumAtt = 0;
    let sumTot = 0;
    const subStats = {};
    sessions.forEach((s) => {
      const sm = s.summary || { total: 0, attended: 0 };
      sumAtt += sm.attended || 0;
      sumTot += sm.total || 0;
      if (!subStats[s.subject]) subStats[s.subject] = { att: 0, tot: 0 };
      subStats[s.subject].att += sm.attended || 0;
      subStats[s.subject].tot += sm.total || 0;
    });
    const avgRate = sumTot > 0 ? ((sumAtt / sumTot) * 100).toFixed(1) : "0.0";

    const subjects = ["All Subjects", ...new Set(sessions.map((s) => s.subject))];
    const courses = ["All Courses", ...new Set(sessions.map((s) => `${s.course} ${s.year} ${s.division}`))];
    const dates = ["All Dates", ...[...new Set(sessions.map((s) => String(s.start_time).split(" ")[0]))].sort().reverse()];

    main.innerHTML = `
      <div class="kpi-grid">
        <div class="stat-card"><div class="stat-top"><div class="stat-icon blue">📋</div></div><div class="stat-value">${totalSessions}</div><div class="stat-label">Total Sessions</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon green">📈</div></div><div class="stat-value">${avgRate}%</div><div class="stat-label">Avg Attendance</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon purple">⚡</div></div><div class="stat-value">${activeCount}</div><div class="stat-label">Active Now</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon ${pendingLeaves ? "orange" : "cyan"}">📝</div></div><div class="stat-value">${pendingLeaves}</div><div class="stat-label">Pending Leaves</div></div>
      </div>

      <div class="card chart-card mb-1">
        <div class="chart-title">📊 Attendance % by Subject</div>
        <div class="chart-box" style="height:220px;"><canvas id="tv-sub-chart"></canvas></div>
      </div>

      <div class="card">
        <div class="form-grid-3">
          <div class="form-group"><label>Filter by Subject</label><select id="tv-sub">${subjects.map((v) => `<option>${escapeHtml(v)}</option>`).join("")}</select></div>
          <div class="form-group"><label>Filter by Course</label><select id="tv-crs">${courses.map((v) => `<option>${escapeHtml(v)}</option>`).join("")}</select></div>
          <div class="form-group"><label>Filter by Date</label><select id="tv-dt">${dates.map((v) => `<option>${escapeHtml(v)}</option>`).join("")}</select></div>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap;margin-top:0.9rem;">
          <button type="button" id="tv-leaves-btn" class="btn btn-ghost btn-sm">📝 Leave Requests${pendingLeaves ? ` <span class="badge badge-amber">${pendingLeaves}</span>` : ""}</button>
          <button type="button" id="tv-defaulters-btn" class="btn btn-danger-soft btn-sm">⚠️ Low-Attendance Defaulters (&lt;75%)</button>
        </div>
      </div>
      <div id="tv-list" class="session-list mt-1"></div>
    `;

    const colors = getChartColors();
    const subLabels = Object.keys(subStats);
    state.chartInstances.push(
      new Chart(main.querySelector("#tv-sub-chart"), {
        type: "bar",
        data: {
          labels: subLabels,
          datasets: [{
            label: "Attendance %",
            data: subLabels.map((k) => (subStats[k].tot > 0 ? Math.round((subStats[k].att / subStats[k].tot) * 100) : 0)),
            backgroundColor: colors.palette[0],
            borderRadius: 6,
          }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: colors.text }, grid: { color: colors.grid } },
            y: { min: 0, max: 100, ticks: { color: colors.text }, grid: { color: colors.grid } },
          },
        },
      })
    );

    main.querySelector("#tv-leaves-btn").addEventListener("click", async () => {
      openModal("📝 Student Leave / Medical Notes", "Review and approve or reject requests", `<p style="color:var(--text-secondary);">Loading...</p>`);
      const loadTeacherLeaves = async () => {
        try {
          const res = await api("/api/teacher/leave-requests");
          const bodyEl = document.getElementById("modal-body");
          if (!bodyEl) return;
          bodyEl.innerHTML = res.requests.length
            ? `<div class="table-wrap"><table>
                <thead><tr><th>Student</th><th>Date</th><th>Subject</th><th>Reason</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>${res.requests.map((r) => `<tr>
                  <td><strong>${escapeHtml(r.student_name)}</strong><br/><span class="mono" style="font-size:0.75rem;color:var(--text-muted);">${escapeHtml(r.roll_number)}</span></td>
                  <td class="mono">${escapeHtml(r.leave_date)}</td>
                  <td>${escapeHtml(r.subject)}</td>
                  <td>${escapeHtml(r.reason)}</td>
                  <td><span class="badge ${r.status === "Approved" ? "badge-emerald" : r.status === "Rejected" ? "badge-red" : "badge-amber"}">${escapeHtml(r.status)}</span></td>
                  <td style="white-space:nowrap;">
                    <button class="btn btn-emerald btn-sm tl-act" data-id="${r.id}" data-st="Approved">✅</button>
                    <button class="btn btn-danger-soft btn-sm tl-act" data-id="${r.id}" data-st="Rejected">❌</button>
                  </td>
                </tr>`).join("")}</tbody>
              </table></div>`
            : `<div class="banner info">No leave requests from your classes yet.</div>`;
          bodyEl.querySelectorAll(".tl-act").forEach((b) => {
            b.addEventListener("click", async () => {
              await api("/api/teacher/leave-requests", {
                method: "POST",
                body: JSON.stringify({ id: Number(b.dataset.id), status: b.dataset.st }),
              });
              showToast(`Marked ${b.dataset.st}`, "success");
              loadTeacherLeaves();
            });
          });
        } catch (err) {
          document.getElementById("modal-body").innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
        }
      };
      loadTeacherLeaves();
    });

    main.querySelector("#tv-defaulters-btn").addEventListener("click", async () => {
      openModal("⚠️ Low-Attendance Defaulters (<75%)", "Based on sessions you conducted", `<p style="color:var(--text-secondary);">Calculating...</p>`);
      try {
        const res = await api("/api/teacher/defaulters?threshold=75");
        const defs = res.students.filter((s) => s.is_defaulter);
        document.getElementById("modal-body").innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;flex-wrap:wrap;gap:8px;">
            <span>Found <strong>${defs.length}</strong> defaulter(s) below 75% (out of ${res.students.length} students)</span>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button id="def-copy-btn" class="btn btn-ghost btn-sm">📋 Copy Roll Numbers</button>
              <button id="def-print-btn" class="btn btn-ghost btn-sm">🖨️ Print Notice</button>
              <button id="def-csv-btn" class="btn btn-emerald btn-sm">📥 Export CSV</button>
            </div>
          </div>
          ${res.students.length ? `
          <div class="table-wrap">
            <table>
              <thead><tr><th>Roll No</th><th>Name</th><th>Course</th><th>Attended</th><th>Total</th><th>%</th><th>Status</th></tr></thead>
              <tbody>
                ${res.students.map((s) => `<tr>
                  <td class="mono"><strong>${escapeHtml(s.roll_number)}</strong></td>
                  <td>${escapeHtml(s.name)}</td>
                  <td>${escapeHtml(s.course)} ${escapeHtml(s.year)} ${escapeHtml(s.division)}</td>
                  <td class="mono">${s.attended_sessions}</td>
                  <td class="mono">${s.total_sessions}</td>
                  <td class="mono"><strong>${s.percentage}%</strong></td>
                  <td><span class="badge ${s.is_defaulter ? "badge-red" : "badge-emerald"}">${s.is_defaulter ? "Defaulter" : "OK"}</span></td>
                </tr>`).join("")}
              </tbody>
            </table>
          </div>` : `<div class="banner info">No student attendance data yet.</div>`}
        `;
        document.getElementById("def-copy-btn").addEventListener("click", async () => {
          const list = (defs.length ? defs : res.students).map((s) => `${s.roll_number} (${s.name} - ${s.percentage}%)`).join("\n");
          try {
            await navigator.clipboard.writeText(list);
            showToast("Copied defaulter list to clipboard!", "success");
          } catch {
            showToast("Clipboard unavailable", "warning");
          }
        });
        document.getElementById("def-print-btn").addEventListener("click", () => {
          window.print();
        });
        document.getElementById("def-csv-btn").addEventListener("click", () => {
          downloadCSV(defs.length ? defs : res.students, ["roll_number", "name", "course", "year", "division", "attended_sessions", "total_sessions", "percentage", "is_defaulter"], "teacher_defaulters.csv");
        });
      } catch (err) {
        document.getElementById("modal-body").innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
      }
    });

    const subSel = main.querySelector("#tv-sub");
    const crsSel = main.querySelector("#tv-crs");
    const dtSel = main.querySelector("#tv-dt");
    const listEl = main.querySelector("#tv-list");

    const renderList = () => {
      const filtered = sessions.filter((s) => {
        const cStr = `${s.course} ${s.year} ${s.division}`;
        const dStr = String(s.start_time).split(" ")[0];
        if (subSel.value !== "All Subjects" && s.subject !== subSel.value) return false;
        if (crsSel.value !== "All Courses" && cStr !== crsSel.value) return false;
        if (dtSel.value !== "All Dates" && dStr !== dtSel.value) return false;
        return true;
      });

      if (!filtered.length) {
        listEl.innerHTML = `<div class="banner info"><span>📭</span><span>No matching summary data available.</span></div>`;
        return;
      }

      listEl.innerHTML = filtered
        .map((s) => {
          const sum = s.summary || { total: 0, attended: 0, absent: 0 };
          const pct = sum.total > 0 ? Math.round((sum.attended / sum.total) * 100) : 0;
          const dStr = String(s.start_time).split(" ")[0];
          return `
            <div class="card session-item">
              <div style="flex:1;min-width:220px;">
                <strong style="font-size:1.05rem;">${escapeHtml(s.subject)}</strong>
                <div style="font-size:0.84rem;color:var(--text-secondary);margin:4px 0 8px;">
                  📚 ${escapeHtml(s.course)} ${escapeHtml(s.year)} ${escapeHtml(s.division)} &nbsp;|&nbsp; 📅 ${escapeHtml(dStr)}
                </div>
                <div style="display:flex;gap:1.25rem;flex-wrap:wrap;font-size:0.85rem;color:var(--text-secondary);">
                  <span>👥 Total: <strong style="color:var(--text-primary);">${sum.total}</strong></span>
                  <span>✅ Present: <strong style="color:var(--emerald);">${sum.attended}</strong></span>
                  <span>❌ Absent: <strong style="color:var(--red);">${sum.absent}</strong></span>
                  <span>📈 Rate: <strong style="color:var(--blue);">${pct}%</strong></span>
                </div>
                <div class="progress-bar"><div class="progress-fill" style="width:${pct}%;"></div></div>
              </div>
              <button class="btn btn-primary btn-sm details-btn" data-id="${s.id}" data-sub="${escapeHtml(s.subject)}" data-date="${escapeHtml(dStr)}">📋 Details</button>
            </div>`;
        })
        .join("");

      listEl.querySelectorAll(".details-btn").forEach((btn) => {
        btn.addEventListener("click", () => openSessionDetailsModal(btn.dataset.id, btn.dataset.sub, btn.dataset.date));
      });
    };

    [subSel, crsSel, dtSel].forEach((el) => el.addEventListener("change", renderList));
    renderList();
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function openSessionDetailsModal(sessionId, subject, dateStr) {
  openModal(`📋 ${subject}`, dateStr, `<p style="color:var(--text-secondary);">Loading records...</p>`);
  try {
    const { records, absent_students = [] } = await api(`/api/teacher/sessions/${sessionId}/attendance`);
    const formatted = records.map((d) => {
      const mt = String(d.mark_time || "");
      const [dv, tv] = mt.includes("T") ? mt.split("T") : mt.split(" ");
      return {
        "Student Name": d.name || "",
        "Roll Number": d.roll_number || "",
        Status: d.status || "",
        Subject: subject,
        Date: dv || "",
        Time: (tv || "").slice(0, 8),
      };
    });

    document.getElementById("modal-body").innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:1rem;">
        <input id="modal-stu-search" type="search" placeholder="🔍 Search by roll no or name..." style="flex:1;min-width:200px;padding:0.5rem 0.8rem;border-radius:8px;border:1px solid var(--border-subtle);background:var(--bg-input);color:var(--text-primary);" />
        <button id="modal-csv-btn" class="btn btn-emerald btn-sm">📥 Download Details (CSV)</button>
      </div>
      <div id="modal-records-host"></div>
      ${absent_students.length ? `
        <h4 style="margin:1.25rem 0 0.65rem;">⏳ Absent / Not Marked (${absent_students.length}) — Manual Override</h4>
        <div id="modal-absent-host" class="table-wrap"></div>
      ` : ""}
    `;

    const renderModalTables = () => {
      const q = (document.getElementById("modal-stu-search").value || "").trim().toLowerCase();
      const fRecs = formatted.filter((r) => !q || r["Student Name"].toLowerCase().includes(q) || r["Roll Number"].toLowerCase().includes(q));
      const recHost = document.getElementById("modal-records-host");
      recHost.innerHTML = fRecs.length
        ? `<div class="table-wrap">
            <table>
              <thead><tr><th>Student Name</th><th>Roll Number</th><th>Status</th><th>Subject</th><th>Date</th><th>Time</th></tr></thead>
              <tbody>
                ${fRecs
                  .map(
                    (r) => `<tr>
                      <td><strong>${escapeHtml(r["Student Name"])}</strong></td>
                      <td class="mono">${escapeHtml(r["Roll Number"])}</td>
                      <td><span class="badge ${r.Status === "Present" || r.Status === "face_verified" || r.Status === "manual_teacher" ? "badge-emerald" : "badge-red"}">${escapeHtml(r.Status)}</span></td>
                      <td>${escapeHtml(r.Subject)}</td>
                      <td class="mono">${escapeHtml(r.Date)}</td>
                      <td class="mono">${escapeHtml(r.Time)}</td>
                    </tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>`
        : `<div class="banner info">No matching attendance records.</div>`;

      const absHost = document.getElementById("modal-absent-host");
      if (absHost) {
        const fAbs = absent_students.filter((a) => !q || a.name.toLowerCase().includes(q) || a.roll_number.toLowerCase().includes(q));
        absHost.innerHTML = fAbs.length
          ? `<table>
              <thead><tr><th>Roll Number</th><th>Student Name</th><th>Action</th></tr></thead>
              <tbody>
                ${fAbs.map((a) => `<tr>
                  <td class="mono"><strong>${escapeHtml(a.roll_number)}</strong></td>
                  <td>${escapeHtml(a.name)}</td>
                  <td><button type="button" class="btn btn-emerald btn-sm det-man-mark" data-roll="${escapeHtml(a.roll_number)}">✅ Mark Present</button></td>
                </tr>`).join("")}
              </tbody>
            </table>`
          : `<div style="padding:0.8rem;color:var(--text-secondary);">No matching absent students.</div>`;

        absHost.querySelectorAll(".det-man-mark").forEach((mb) => {
          mb.addEventListener("click", async () => {
            mb.disabled = true;
            try {
              const res = await api(`/api/teacher/sessions/${sessionId}/manual-mark`, {
                method: "POST",
                body: JSON.stringify({ roll_number: mb.dataset.roll }),
              });
              showToast(res.message, "success");
              openSessionDetailsModal(sessionId, subject, dateStr);
            } catch (err) {
              showToast(err.message, "error");
              mb.disabled = false;
            }
          });
        });
      }
    };

    document.getElementById("modal-stu-search").addEventListener("input", renderModalTables);
    renderModalTables();
    document.getElementById("modal-csv-btn").addEventListener("click", () => {
      downloadCSV(formatted, ["Student Name", "Roll Number", "Status", "Subject", "Date", "Time"], `detailed_attendance_${sessionId}.csv`);
    });
  } catch (err) {
    document.getElementById("modal-body").innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderTeacherHistory(main) {
  try {
    const { sessions } = await api("/api/teacher/sessions?limit=100&with_summary=1");
    if (!sessions.length) {
      main.innerHTML = `<div class="banner info"><span>📭</span><span>No session history.</span></div>`;
      return;
    }

    const dates = ["All Dates", ...[...new Set(sessions.map((s) => String(s.start_time).split(" ")[0]))].sort().reverse()];

    main.innerHTML = `
      <div class="card">
        <div class="form-group" style="max-width:300px;">
          <label for="th-date">Filter History by Date</label>
          <select id="th-date">${dates.map((d) => `<option>${escapeHtml(d)}</option>`).join("")}</select>
        </div>
      </div>
      <div id="th-list" class="session-list mt-1"></div>
    `;

    const sel = main.querySelector("#th-date");
    const listEl = main.querySelector("#th-list");

    const renderList = () => {
      const filtered = sel.value === "All Dates" ? sessions : sessions.filter((s) => String(s.start_time).startsWith(sel.value));
      listEl.innerHTML = filtered
        .map((s) => {
          const sum = s.summary || { total: 0, attended: 0, absent: 0 };
          const isLive = s.status === "active";
          return `
            <div class="card session-item">
              <div>
                <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
                  <strong style="font-size:1.05rem;">${escapeHtml(s.subject)}</strong>
                  <span class="badge ${isLive ? "badge-emerald" : "badge-slate"}">${isLive ? "LIVE" : "ENDED"}</span>
                </div>
                <div style="font-size:0.84rem;color:var(--text-secondary);">
                  ${escapeHtml(s.course)} — Year ${escapeHtml(s.year)}, Division ${escapeHtml(s.division)}<br/>
                  🕒 <span class="mono">${escapeHtml(s.start_time)}</span>
                </div>
              </div>
              <div style="display:flex;gap:1.25rem;text-align:center;">
                <div><div class="stat-value" style="font-size:1.25rem;">${sum.total}</div><div class="stat-label">Expected</div></div>
                <div><div class="stat-value" style="font-size:1.25rem;color:var(--emerald);">${sum.attended}</div><div class="stat-label">Present</div></div>
                <div><div class="stat-value" style="font-size:1.25rem;color:var(--red);">${sum.absent}</div><div class="stat-label">Absent</div></div>
              </div>
            </div>`;
        })
        .join("");
    };

    sel.addEventListener("change", renderList);
    renderList();
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

// ═══════════════════════════════════════════════════════════════
// ADMIN PORTAL
// ═══════════════════════════════════════════════════════════════

async function renderAdminDashboard(main) {
  try {
    const data = await api("/api/admin/overview");
    const st = data.stats;

    main.innerHTML = `
      <div class="kpi-grid">
        <div class="stat-card"><div class="stat-top"><div class="stat-icon blue">🎓</div></div><div class="stat-value">${st.students}</div><div class="stat-label">Students</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon purple">👨‍🏫</div></div><div class="stat-value">${st.teachers}</div><div class="stat-label">Teachers</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon green">⚡</div></div><div class="stat-value">${st.active_sessions}</div><div class="stat-label">Active Sessions</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon orange">📋</div></div><div class="stat-value">${st.total_sessions}</div><div class="stat-label">Sessions</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon cyan">✅</div></div><div class="stat-value">${st.total_attendance}</div><div class="stat-label">Attendance</div></div>
        <div class="stat-card"><div class="stat-top"><div class="stat-icon ${data.pending_leaves ? "orange" : "blue"}">📝</div></div><div class="stat-value">${data.pending_leaves || 0}</div><div class="stat-label">Pending Leaves</div></div>
      </div>

      <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;margin-bottom:1.25rem;">
        <button type="button" id="adm-audit-btn" class="btn btn-ghost btn-sm">📜 Admin Audit Log</button>
        <a href="/api/admin/backup-db" class="btn btn-emerald btn-sm" style="text-decoration:none;">💾 Download DB Backup</a>
      </div>

      ${
        (data.active_sessions_list || []).length
          ? `<div class="card mb-1">
              <div class="section-head" style="margin-bottom:0.9rem;">
                <h3>⚡ Live Active Sessions (${data.active_sessions_list.length})</h3>
                <span class="badge badge-emerald">● LIVE</span>
              </div>
              <div class="session-list">
                ${data.active_sessions_list
                  .map(
                    (a) => `
                  <div class="card session-item${a.radar?.enabled ? " radar-on" : ""}" style="padding:0.95rem 1.15rem;">
                    <div>
                      <strong>${escapeHtml(a.subject)}</strong>
                      ${a.radar?.enabled ? `<span class="badge badge-radar" style="margin-left:6px;">📡 RADAR ${Math.round(a.radar.radius_meters)}m</span>` : ""}
                      <div style="font-size:0.82rem;color:var(--text-secondary);margin-top:4px;">
                        👨‍🏫 ${escapeHtml(a.teacher_name || "-")} · 🎓 ${escapeHtml(a.course)} (${escapeHtml(a.year)} ${escapeHtml(a.division)}) · PIN: <strong class="mono">${escapeHtml(a.session_pin)}</strong>
                      </div>
                    </div>
                    <button type="button" class="btn btn-danger-soft btn-sm adm-force-end" data-id="${a.id}">⏹ Force End</button>
                  </div>`
                  )
                  .join("")}
              </div>
            </div>`
          : ""
      }

      <div class="charts-grid">
        <div class="card chart-card">
          <div class="chart-title">Student Distribution by Course</div>
          <div class="chart-box"><canvas id="adm-course-pie"></canvas></div>
        </div>
        <div class="card chart-card">
          <div class="chart-title">Attendance Verification Status</div>
          <div class="chart-box"><canvas id="adm-status-bar"></canvas></div>
        </div>
      </div>

      <div class="card">
        <h3 style="margin-bottom:1rem;">📋 Recent Sessions</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Teacher</th><th>Subject</th><th>Course</th><th>Started</th><th>Status</th><th>Attendance</th></tr></thead>
            <tbody>
              ${data.recent_sessions
                .map(
                  (r) => `<tr>
                    <td><strong>${escapeHtml(r.teacher)}</strong></td>
                    <td>${escapeHtml(r.subject)}</td>
                    <td>${escapeHtml(r.course)}</td>
                    <td class="mono">${escapeHtml(r.started)}</td>
                    <td><span class="badge ${r.status === "active" ? "badge-emerald" : "badge-slate"}">${escapeHtml(r.status)}</span></td>
                    <td class="mono">${r.attended}/${r.total}</td>
                  </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;

    const colors = getChartColors();
    const courseCounts = {};
    data.students.forEach((s) => {
      courseCounts[s.course] = (courseCounts[s.course] || 0) + 1;
    });

    state.chartInstances.push(
      new Chart(main.querySelector("#adm-course-pie"), {
        type: "doughnut",
        data: {
          labels: Object.keys(courseCounts),
          datasets: [{ data: Object.values(courseCounts), backgroundColor: colors.palette, borderWidth: 0 }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: "60%",
          plugins: { legend: { position: "bottom", labels: { color: colors.text } } },
        },
      })
    );

    state.chartInstances.push(
      new Chart(main.querySelector("#adm-status-bar"), {
        type: "bar",
        data: {
          labels: data.status_distribution.map((d) => d.verification_status),
          datasets: [{ label: "Count", data: data.status_distribution.map((d) => d.count), backgroundColor: colors.palette[1], borderRadius: 6 }],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: {
            x: { ticks: { color: colors.text }, grid: { color: colors.grid } },
            y: { ticks: { color: colors.text, precision: 0 }, grid: { color: colors.grid }, beginAtZero: true },
          },
        },
      })
    );

    main.querySelectorAll(".adm-force-end").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await api(`/api/admin/sessions/${btn.dataset.id}/end`, { method: "POST" });
        showToast("Session force-ended", "success");
        renderAdminDashboard(main);
      });
    });

    main.querySelector("#adm-audit-btn")?.addEventListener("click", async () => {
      openModal("📜 Admin Audit Log", "Recent administrative actions", `<p style="color:var(--text-secondary);">Loading...</p>`);
      try {
        const res = await api("/api/admin/audit-logs");
        document.getElementById("modal-body").innerHTML = res.logs.length
          ? `<div class="table-wrap"><table>
              <thead><tr><th>Time</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
              <tbody>${res.logs.map((l) => `<tr>
                <td class="mono" style="font-size:0.78rem;">${escapeHtml(l.created_at)}</td>
                <td><span class="badge badge-blue">${escapeHtml(l.action)}</span></td>
                <td class="mono">${escapeHtml(l.target)}</td>
                <td>${escapeHtml(l.details)}</td>
              </tr>`).join("")}</tbody>
            </table></div>`
          : `<div class="banner info">No audit actions logged yet.</div>`;
      } catch (err) {
        document.getElementById("modal-body").innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
      }
    });
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderAdminStudents(main) {
  try {
    const [{ students }, opts] = await Promise.all([api("/api/admin/students"), api("/api/admin/options")]);

    main.innerHTML = `
      <div class="tabs-bar">
        <button class="tab-btn active" data-tab="view">📋 View Students</button>
        <button class="tab-btn" data-tab="add">➕ Add Student</button>
        <button class="tab-btn" data-tab="bulk">📤 Bulk Import (CSV)</button>
        <button class="tab-btn" data-tab="delete">🗑️ Delete Student</button>
      </div>
      <div id="adm-stu-tab-body"></div>
    `;

    const body = main.querySelector("#adm-stu-tab-body");

    const showTab = (tab) => {
      main.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));

      if (tab === "view") {
        if (!students.length) {
          body.innerHTML = `<div class="banner info">No students enrolled.</div>`;
          return;
        }
        const courses = ["All", ...new Set(students.map((s) => s.course))];
        const years = ["All", ...new Set(students.map((s) => s.year))];
        const divs = ["All", ...new Set(students.map((s) => s.division))];

        body.innerHTML = `
          <div class="card stack-md">
            <div class="form-grid-3">
              <div class="form-group"><label>Search Roll No / Name / Email</label><input id="as-q" type="search" placeholder="🔍 Type to search..." /></div>
              <div class="form-group"><label>Filter by Course</label><select id="as-c">${courses.map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select></div>
              <div class="form-group">
                <label>Face Status</label>
                <select id="as-face">
                  <option value="All">All</option>
                  <option value="Registered">Registered ✅</option>
                  <option value="Unregistered">Not Registered ❌</option>
                </select>
              </div>
            </div>
            <div class="form-grid-2">
              <div class="form-group"><label>Filter by Year</label><select id="as-y">${years.map((y) => `<option>${escapeHtml(y)}</option>`).join("")}</select></div>
              <div class="form-group"><label>Filter by Division</label><select id="as-d">${divs.map((d) => `<option>${escapeHtml(d)}</option>`).join("")}</select></div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
              <span id="as-count" style="font-size:0.9rem;color:var(--text-secondary);"></span>
              <button id="as-csv" class="btn btn-emerald btn-sm">📥 Download as CSV</button>
            </div>
            <div id="as-table" class="table-wrap"></div>
          </div>
        `;

        const qInp = body.querySelector("#as-q");
        const fSel = body.querySelector("#as-face");
        const cSel = body.querySelector("#as-c");
        const ySel = body.querySelector("#as-y");
        const dSel = body.querySelector("#as-d");

        const renderTable = () => {
          const q = (qInp.value || "").trim().toLowerCase();
          const filtered = students.filter((s) => {
            if (cSel.value !== "All" && s.course !== cSel.value) return false;
            if (ySel.value !== "All" && s.year !== ySel.value) return false;
            if (dSel.value !== "All" && s.division !== dSel.value) return false;
            if (fSel.value === "Registered" && !s.has_face) return false;
            if (fSel.value === "Unregistered" && s.has_face) return false;
            if (q && !`${s.roll_number} ${s.name} ${s.email}`.toLowerCase().includes(q)) return false;
            return true;
          });
          body.querySelector("#as-count").innerHTML = `Total Students: <strong>${filtered.length}</strong>`;
          body.querySelector("#as-table").innerHTML = `
            <table>
              <thead><tr><th>Roll No</th><th>Name</th><th>Email</th><th>Course</th><th>Year</th><th>Div</th><th>Face</th><th>Action</th></tr></thead>
              <tbody>
                ${filtered
                  .map(
                    (s) => `<tr>
                      <td class="mono"><strong>${escapeHtml(s.roll_number)}</strong></td>
                      <td>${escapeHtml(s.name)}</td>
                      <td>${escapeHtml(s.email)}</td>
                      <td>${escapeHtml(s.course)}</td>
                      <td>${escapeHtml(s.year)}</td>
                      <td>${escapeHtml(s.division)}</td>
                      <td><span class="badge ${s.has_face ? "badge-emerald" : "badge-amber"}">${s.has_face ? "✅" : "❌"}</span></td>
                      <td><button type="button" class="btn btn-ghost btn-sm as-edit-btn" data-id="${s.id}">✏️ Edit</button></td>
                    </tr>`
                  )
                  .join("")}
              </tbody>
            </table>`;

          body.querySelectorAll(".as-edit-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
              const s = students.find((x) => String(x.id) === btn.dataset.id);
              if (!s) return;
              openModal(
                `✏️ Edit Student: ${s.roll_number}`,
                "Update details or reset password",
                `
                  <form id="edit-stu-form" class="form-stack">
                    <div class="form-grid-2">
                      <div class="form-group"><label>Full Name</label><input id="es-name" value="${escapeHtml(s.name)}" required /></div>
                      <div class="form-group"><label>Email</label><input id="es-email" type="email" value="${escapeHtml(s.email)}" required /></div>
                      <div class="form-group"><label>Phone</label><input id="es-phone" value="${escapeHtml(s.phone || "")}" /></div>
                      <div class="form-group"><label>Course</label><select id="es-course">${opts.courses.map((c) => `<option ${c === s.course ? "selected" : ""}>${escapeHtml(c)}</option>`).join("")}</select></div>
                      <div class="form-group"><label>Year</label><select id="es-year">${opts.years.map((y) => `<option ${y === s.year ? "selected" : ""}>${escapeHtml(y)}</option>`).join("")}</select></div>
                      <div class="form-group"><label>Division</label><select id="es-div">${opts.divisions.map((d) => `<option ${d === s.division ? "selected" : ""}>${escapeHtml(d)}</option>`).join("")}</select></div>
                    </div>
                    <div class="form-group"><label>Reset Password (Optional, min 6 chars)</label><input id="es-pw" type="password" placeholder="Leave blank to keep current password" /></div>
                    <button type="submit" class="btn btn-primary btn-full">💾 Save Changes</button>
                  </form>
                `
              );
              document.getElementById("edit-stu-form").addEventListener("submit", async (e) => {
                e.preventDefault();
                try {
                  const res = await api(`/api/admin/students/${s.id}`, {
                    method: "PUT",
                    body: JSON.stringify({
                      name: document.getElementById("es-name").value,
                      email: document.getElementById("es-email").value,
                      phone: document.getElementById("es-phone").value,
                      course: document.getElementById("es-course").value,
                      year: document.getElementById("es-year").value,
                      division: document.getElementById("es-div").value,
                      new_password: document.getElementById("es-pw").value,
                    }),
                  });
                  closeModal();
                  showToast(res.message, "success");
                  renderAdminStudents(main);
                } catch (err) {
                  showToast(err.message, "error");
                }
              });
            });
          });
          body.querySelector("#as-csv").onclick = () =>
            downloadCSV(filtered, ["roll_number", "name", "email", "course", "year", "division", "phone"], "students_list.csv");
        };
        [cSel, ySel, dSel, fSel].forEach((el) => el.addEventListener("change", renderTable));
        qInp.addEventListener("input", renderTable);
        renderTable();
      } else if (tab === "add") {
        body.innerHTML = `
          <div class="card" style="max-width:760px;">
            <form id="add-student-form" class="form-stack">
              <div class="form-grid-2">
                <div class="form-group"><label>Roll Number</label><input name="roll_number" required /></div>
                <div class="form-group"><label>Full Name</label><input name="name" required /></div>
                <div class="form-group"><label>Email</label><input name="email" type="email" required /></div>
                <div class="form-group"><label>Phone</label><input name="phone" required /></div>
                <div class="form-group"><label>Password</label><input name="password" type="password" required /></div>
                <div class="form-group"><label>Course</label><select name="course">${opts.courses.map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Year</label><select name="year">${opts.years.map((y) => `<option>${escapeHtml(y)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Division</label><select name="division">${opts.divisions.map((d) => `<option>${escapeHtml(d)}</option>`).join("")}</select></div>
              </div>
              <button type="submit" class="btn btn-primary btn-full">➕ Add Student</button>
            </form>
          </div>
        `;
        body.querySelector("#add-student-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const payload = Object.fromEntries(new FormData(e.target).entries());
          try {
            const res = await api("/api/admin/students", { method: "POST", body: JSON.stringify(payload) });
            showToast(res.message, "success");
            renderAdminStudents(main);
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      } else if (tab === "bulk") {
        body.innerHTML = `
          <div class="card stack-md" style="max-width:760px;">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
              <div>
                <strong>📤 Bulk Student Import (CSV)</strong>
                <div style="font-size:0.82rem;color:var(--text-secondary);">Columns: <span class="mono">roll_number,name,email,course,year,division,phone,password</span></div>
              </div>
              <button type="button" id="bulk-sample-btn" class="btn btn-ghost btn-sm">📥 Sample CSV</button>
            </div>
            <div class="form-group">
              <label for="bulk-csv-file">Upload CSV File</label>
              <input id="bulk-csv-file" type="file" accept=".csv,text/csv" />
            </div>
            <div id="bulk-preview" class="banner info hidden"></div>
            <button type="button" id="bulk-import-btn" class="btn btn-primary btn-full" disabled>📤 Import Students</button>
            <div id="bulk-result"></div>
          </div>
        `;
        let parsedRows = [];
        const fileEl = body.querySelector("#bulk-csv-file");
        const prevEl = body.querySelector("#bulk-preview");
        const impBtn = body.querySelector("#bulk-import-btn");

        body.querySelector("#bulk-sample-btn").addEventListener("click", () => {
          downloadCSV(
            [{ roll_number: "DATA101", name: "Aarav Sharma", email: "aarav@example.com", course: opts.courses[0] || "B.Tech", year: opts.years[0] || "First Year", division: opts.divisions[0] || "A", phone: "9876543210", password: "student123" }],
            ["roll_number", "name", "email", "course", "year", "division", "phone", "password"],
            "students_sample.csv"
          );
        });

        fileEl.addEventListener("change", async () => {
          const f = fileEl.files?.[0];
          if (!f) return;
          const text = await f.text();
          const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          if (lines.length < 2) {
            showToast("CSV must have a header row and at least 1 data row", "error");
            return;
          }
          const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
          parsedRows = lines.slice(1).map((line) => {
            const cols = line.split(",").map((c) => c.trim());
            const obj = {};
            headers.forEach((h, i) => { obj[h] = cols[i] || ""; });
            return obj;
          });
          prevEl.classList.remove("hidden");
          prevEl.innerHTML = `<span>📄</span><span>Ready to import <strong>${parsedRows.length}</strong> student(s) from <strong>${escapeHtml(f.name)}</strong>.</span>`;
          impBtn.disabled = false;
        });

        impBtn.addEventListener("click", async () => {
          impBtn.disabled = true;
          try {
            const res = await api("/api/admin/students/bulk", {
              method: "POST",
              body: JSON.stringify({ students: parsedRows }),
            });
            showToast(res.message, "success");
            body.querySelector("#bulk-result").innerHTML = `
              <div class="banner ${res.failed_count ? "warning" : "success"}">
                <span>✅</span>
                <span>${escapeHtml(res.message)}</span>
              </div>`;
          } catch (err) {
            showToast(err.message, "error");
          } finally {
            impBtn.disabled = false;
          }
        });
      } else if (tab === "delete") {
        if (!students.length) {
          body.innerHTML = `<div class="banner info">No students to delete.</div>`;
          return;
        }
        body.innerHTML = `
          <div class="card stack-md" style="max-width:600px;">
            <div class="form-group">
              <label>Select Student to Delete</label>
              <select id="del-stu-sel">
                ${students.map((s) => `<option value="${s.id}">${escapeHtml(s.roll_number)} - ${escapeHtml(s.name)}</option>`).join("")}
              </select>
            </div>
            <div id="del-stu-warn" class="banner warning"></div>
            <button id="del-stu-btn" class="btn btn-danger btn-full">🗑️ Delete Student</button>
          </div>
        `;
        const sel = body.querySelector("#del-stu-sel");
        const warn = body.querySelector("#del-stu-warn");
        const updateWarn = () => {
          const s = students.find((x) => String(x.id) === sel.value);
          warn.innerHTML = `<span>⚠️</span><span>This will permanently delete <strong>${escapeHtml(s.name)}</strong> (Roll: ${escapeHtml(s.roll_number)})</span>`;
        };
        sel.addEventListener("change", updateWarn);
        updateWarn();
        body.querySelector("#del-stu-btn").addEventListener("click", async () => {
          await api(`/api/admin/students/${sel.value}`, { method: "DELETE" });
          showToast("Student deleted", "success");
          renderAdminStudents(main);
        });
      }
    };

    main.querySelectorAll(".tab-btn").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
    showTab("view");
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderAdminTeachers(main) {
  try {
    const [{ teachers }, opts] = await Promise.all([api("/api/admin/teachers"), api("/api/admin/options")]);

    main.innerHTML = `
      <div class="tabs-bar">
        <button class="tab-btn active" data-tab="view">📋 View Teachers</button>
        <button class="tab-btn" data-tab="add">➕ Add Teacher</button>
        <button class="tab-btn" data-tab="assign">📚 Assign Courses</button>
        <button class="tab-btn" data-tab="delete">🗑️ Delete Teacher</button>
      </div>
      <div id="adm-teach-tab-body"></div>
    `;

    const body = main.querySelector("#adm-teach-tab-body");

    const showTab = (tab) => {
      main.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));

      if (tab === "view") {
        if (!teachers.length) {
          body.innerHTML = `<div class="banner info">No teachers registered.</div>`;
          return;
        }
        body.innerHTML = `<div class="session-list">${teachers
          .map(
            (t) => `
            <div class="card session-item">
              <div>
                <strong style="font-size:1.05rem;">👨‍🏫 ${escapeHtml(t.name)}</strong>
                <div style="font-size:0.84rem;color:var(--text-secondary);margin-top:4px;">
                  ID: <span class="mono">${escapeHtml(t.teacher_id)}</span> · ${escapeHtml(t.email)}
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <div style="text-align:center;margin-right:6px;">
                  <div style="font-size:1.25rem;font-weight:800;">${t.assignments.length}</div>
                  <div class="stat-label">Assignments</div>
                </div>
                <button class="btn btn-ghost btn-sm edit-teach-btn" data-id="${t.id}">✏️ Edit</button>
                <button class="btn btn-ghost btn-sm view-teach-btn" data-id="${t.id}">View Details</button>
              </div>
            </div>`
          )
          .join("")}</div>`;

        body.querySelectorAll(".edit-teach-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const t = teachers.find((x) => String(x.id) === btn.dataset.id);
            if (!t) return;
            openModal(
              `✏️ Edit Teacher: ${t.teacher_id}`,
              "Update details or reset password",
              `
                <form id="edit-teach-form" class="form-stack">
                  <div class="form-grid-2">
                    <div class="form-group"><label>Full Name</label><input id="et-name" value="${escapeHtml(t.name)}" required /></div>
                    <div class="form-group"><label>Email</label><input id="et-email" type="email" value="${escapeHtml(t.email)}" required /></div>
                  </div>
                  <div class="form-group"><label>Phone</label><input id="et-phone" value="${escapeHtml(t.phone || "")}" /></div>
                  <div class="form-group"><label>Reset Password (Optional, min 6 chars)</label><input id="et-pw" type="password" placeholder="Leave blank to keep current password" /></div>
                  <button type="submit" class="btn btn-primary btn-full">💾 Save Changes</button>
                </form>
              `
            );
            document.getElementById("edit-teach-form").addEventListener("submit", async (e) => {
              e.preventDefault();
              try {
                const res = await api(`/api/admin/teachers/${t.id}`, {
                  method: "PUT",
                  body: JSON.stringify({
                    name: document.getElementById("et-name").value,
                    email: document.getElementById("et-email").value,
                    phone: document.getElementById("et-phone").value,
                    new_password: document.getElementById("et-pw").value,
                  }),
                });
                closeModal();
                showToast(res.message, "success");
                renderAdminTeachers(main);
              } catch (err) {
                showToast(err.message, "error");
              }
            });
          });
        });

        body.querySelectorAll(".view-teach-btn").forEach((btn) => {
          btn.addEventListener("click", () => {
            const t = teachers.find((x) => String(x.id) === btn.dataset.id);
            const html = t.assignments.length
              ? t.assignments
                  .map(
                    (a) =>
                      `<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;padding:0.7rem 1rem;margin-bottom:8px;border-radius:8px;background:rgba(139,92,246,0.08);border-left:3px solid var(--purple);">
                        <div><strong>${escapeHtml(a.subject)}</strong> — ${escapeHtml(a.course)} (Year ${escapeHtml(a.year)}, Div ${escapeHtml(a.division)})</div>
                        <button type="button" class="btn btn-danger-soft btn-sm unassign-btn" data-aid="${a.id}">🗑️</button>
                      </div>`
                  )
                  .join("")
              : `<p style="color:var(--text-secondary);">No course assignments.</p>`;
            openModal(`Details: ${t.name}`, `ID: ${t.teacher_id} · ${t.email}`, html);
            document.querySelectorAll(".unassign-btn").forEach((ub) => {
              ub.addEventListener("click", async () => {
                await api(`/api/admin/teachers/assignments/${ub.dataset.aid}`, { method: "DELETE" });
                closeModal();
                showToast("Course assignment removed", "success");
                renderAdminTeachers(main);
              });
            });
          });
        });
      } else if (tab === "add") {
        body.innerHTML = `
          <div class="card" style="max-width:720px;">
            <form id="add-teacher-form" class="form-stack">
              <div class="form-grid-2">
                <div class="form-group"><label>Teacher ID</label><input name="teacher_id" required /></div>
                <div class="form-group"><label>Full Name</label><input name="name" required /></div>
                <div class="form-group"><label>Email</label><input name="email" type="email" required /></div>
                <div class="form-group"><label>Phone</label><input name="phone" required /></div>
              </div>
              <div class="form-group"><label>Password</label><input name="password" type="password" required /></div>
              <button type="submit" class="btn btn-primary btn-full">➕ Add Teacher</button>
            </form>
          </div>
        `;
        body.querySelector("#add-teacher-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const payload = Object.fromEntries(new FormData(e.target).entries());
          try {
            const res = await api("/api/admin/teachers", { method: "POST", body: JSON.stringify(payload) });
            showToast(res.message, "success");
            renderAdminTeachers(main);
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      } else if (tab === "assign") {
        if (!teachers.length) {
          body.innerHTML = `<div class="banner info">No teachers registered.</div>`;
          return;
        }
        body.innerHTML = `
          <div class="card" style="max-width:760px;">
            <form id="assign-course-form" class="form-stack">
              <div class="form-group">
                <label>Select Teacher</label>
                <select name="teacher_db_id">${teachers.map((t) => `<option value="${t.id}">${escapeHtml(t.teacher_id)} - ${escapeHtml(t.name)}</option>`).join("")}</select>
              </div>
              <div class="form-grid-3">
                <div class="form-group"><label>Course</label><select name="course">${opts.courses.map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Year</label><select name="year">${opts.years.map((y) => `<option>${escapeHtml(y)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Division</label><select name="division">${opts.divisions.map((d) => `<option>${escapeHtml(d)}</option>`).join("")}</select></div>
              </div>
              <div class="form-group"><label>Subject Name</label><input name="subject" required /></div>
              <button type="submit" class="btn btn-primary btn-full">📚 Assign Course</button>
            </form>
          </div>
        `;
        body.querySelector("#assign-course-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const payload = Object.fromEntries(new FormData(e.target).entries());
          try {
            const res = await api(`/api/admin/teachers/${payload.teacher_db_id}/assign`, {
              method: "POST",
              body: JSON.stringify(payload),
            });
            showToast(res.message, "success");
            renderAdminTeachers(main);
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      } else if (tab === "bulk") {
        body.innerHTML = `
          <div class="card stack-md" style="max-width:760px;">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
              <div>
                <strong>📤 Bulk Student Import (CSV)</strong>
                <div style="font-size:0.82rem;color:var(--text-secondary);">Columns: <span class="mono">roll_number,name,email,course,year,division,phone,password</span></div>
              </div>
              <button type="button" id="bulk-sample-btn" class="btn btn-ghost btn-sm">📥 Sample CSV</button>
            </div>
            <div class="form-group">
              <label for="bulk-csv-file">Upload CSV File</label>
              <input id="bulk-csv-file" type="file" accept=".csv,text/csv" />
            </div>
            <div id="bulk-preview" class="banner info hidden"></div>
            <button type="button" id="bulk-import-btn" class="btn btn-primary btn-full" disabled>📤 Import Students</button>
            <div id="bulk-result"></div>
          </div>
        `;
        let parsedRows = [];
        const fileEl = body.querySelector("#bulk-csv-file");
        const prevEl = body.querySelector("#bulk-preview");
        const impBtn = body.querySelector("#bulk-import-btn");

        body.querySelector("#bulk-sample-btn").addEventListener("click", () => {
          downloadCSV(
            [{ roll_number: "DATA101", name: "Aarav Sharma", email: "aarav@example.com", course: opts.courses[0] || "B.Tech", year: opts.years[0] || "First Year", division: opts.divisions[0] || "A", phone: "9876543210", password: "student123" }],
            ["roll_number", "name", "email", "course", "year", "division", "phone", "password"],
            "students_sample.csv"
          );
        });

        fileEl.addEventListener("change", async () => {
          const f = fileEl.files?.[0];
          if (!f) return;
          const text = await f.text();
          const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          if (lines.length < 2) {
            showToast("CSV must have a header row and at least 1 data row", "error");
            return;
          }
          const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
          parsedRows = lines.slice(1).map((line) => {
            const cols = line.split(",").map((c) => c.trim());
            const obj = {};
            headers.forEach((h, i) => { obj[h] = cols[i] || ""; });
            return obj;
          });
          prevEl.classList.remove("hidden");
          prevEl.innerHTML = `<span>📄</span><span>Ready to import <strong>${parsedRows.length}</strong> student(s) from <strong>${escapeHtml(f.name)}</strong>.</span>`;
          impBtn.disabled = false;
        });

        impBtn.addEventListener("click", async () => {
          impBtn.disabled = true;
          try {
            const res = await api("/api/admin/students/bulk", {
              method: "POST",
              body: JSON.stringify({ students: parsedRows }),
            });
            showToast(res.message, "success");
            body.querySelector("#bulk-result").innerHTML = `
              <div class="banner ${res.failed_count ? "warning" : "success"}">
                <span>✅</span>
                <span>${escapeHtml(res.message)}</span>
              </div>`;
          } catch (err) {
            showToast(err.message, "error");
          } finally {
            impBtn.disabled = false;
          }
        });
      } else if (tab === "delete") {
        if (!teachers.length) {
          body.innerHTML = `<div class="banner info">No teachers to delete.</div>`;
          return;
        }
        body.innerHTML = `
          <div class="card stack-md" style="max-width:600px;">
            <div class="form-group">
              <label>Select Teacher to Delete</label>
              <select id="del-teach-sel">${teachers.map((t) => `<option value="${t.id}">${escapeHtml(t.teacher_id)} - ${escapeHtml(t.name)}</option>`).join("")}</select>
            </div>
            <div id="del-teach-warn" class="banner warning"></div>
            <button id="del-teach-btn" class="btn btn-danger btn-full">🗑️ Delete Teacher</button>
          </div>
        `;
        const sel = body.querySelector("#del-teach-sel");
        const warn = body.querySelector("#del-teach-warn");
        const updateWarn = () => {
          const t = teachers.find((x) => String(x.id) === sel.value);
          warn.innerHTML = `<span>⚠️</span><span>This will permanently delete <strong>${escapeHtml(t.name)}</strong></span>`;
        };
        sel.addEventListener("change", updateWarn);
        updateWarn();
        body.querySelector("#del-teach-btn").addEventListener("click", async () => {
          await api(`/api/admin/teachers/${sel.value}`, { method: "DELETE" });
          showToast("Teacher deleted", "success");
          renderAdminTeachers(main);
        });
      }
    };

    main.querySelectorAll(".tab-btn").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
    showTab("view");
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderAdminLogs(main) {
  try {
    const [{ teachers }, { students }] = await Promise.all([api("/api/admin/teachers"), api("/api/admin/students")]);
    const courses = [...new Set(students.map((s) => s.course))];
    const today = new Date().toISOString().slice(0, 10);
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);

    main.innerHTML = `
      <div class="card stack-md">
        <div class="form-grid-3">
          <div class="form-group">
            <label>Filter by Teacher</label>
            <select id="log-teacher"><option value="">All</option>${teachers.map((t) => `<option value="${t.id}">${escapeHtml(t.teacher_id)} - ${escapeHtml(t.name)}</option>`).join("")}</select>
          </div>
          <div class="form-group">
            <label>Filter by Course</label>
            <select id="log-course"><option value="">All</option>${courses.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("")}</select>
          </div>
          <div class="form-grid-2">
            <div class="form-group"><label>From</label><input id="log-from" type="date" value="${thirtyDaysAgo}" max="${today}" /></div>
            <div class="form-group"><label>To</label><input id="log-to" type="date" value="${today}" max="${today}" /></div>
          </div>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
          <span id="log-count" style="font-size:0.9rem;color:var(--text-secondary);"></span>
          <button id="log-csv" class="btn btn-emerald btn-sm">📥 Download as CSV</button>
        </div>
        <div id="log-table" class="table-wrap"></div>
      </div>
    `;

    let currentLogs = [];
    const loadLogs = async () => {
      const params = new URLSearchParams({
        teacher_db_id: main.querySelector("#log-teacher").value,
        course: main.querySelector("#log-course").value,
        date_from: main.querySelector("#log-from").value,
        date_to: main.querySelector("#log-to").value,
      });
      const { logs } = await api(`/api/admin/logs?${params.toString()}`);
      currentLogs = logs;
      main.querySelector("#log-count").innerHTML = `Total Records: <strong>${logs.length}</strong>`;
      const tbl = main.querySelector("#log-table");
      if (!logs.length) {
        tbl.innerHTML = `<div style="padding:1.25rem;color:var(--text-secondary);">No attendance logs found for the selected filters.</div>`;
        return;
      }
      tbl.innerHTML = `
        <table>
          <thead><tr><th>Roll No</th><th>Name</th><th>Subject</th><th>Course</th><th>Date</th><th>Status</th></tr></thead>
          <tbody>
            ${logs
              .map(
                (l) => `<tr>
                  <td class="mono"><strong>${escapeHtml(l.roll_number)}</strong></td>
                  <td>${escapeHtml(l.name)}</td>
                  <td>${escapeHtml(l.subject)}</td>
                  <td>${escapeHtml(l.course)}</td>
                  <td class="mono">${escapeHtml(l.mark_time)}</td>
                  <td><span class="badge badge-emerald">${escapeHtml(l.verification_status)}</span></td>
                </tr>`
              )
              .join("")}
          </tbody>
        </table>`;
    };

    ["#log-teacher", "#log-course", "#log-from", "#log-to"].forEach((id) => {
      main.querySelector(id).addEventListener("change", loadLogs);
    });
    main.querySelector("#log-csv").addEventListener("click", () => {
      downloadCSV(currentLogs, ["roll_number", "name", "subject", "course", "mark_time", "verification_status"], "attendance_logs.csv");
    });

    await loadLogs();
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderAdminAnalytics(main) {
  try {
    const data = await api("/api/admin/analytics");

    main.innerHTML = `
      <div class="tabs-bar">
        <button class="tab-btn active" data-tab="course">📚 Course Analytics</button>
        <button class="tab-btn" data-tab="teacher">👨‍🏫 Teacher Analytics</button>
        <button class="tab-btn" data-tab="trends">📈 Attendance Trends</button>
        <button class="tab-btn" data-tab="defaulters">⚠️ Defaulters (&lt;75%)</button>
      </div>
      <div id="adm-ana-body"></div>
    `;

    const body = main.querySelector("#adm-ana-body");
    const colors = getChartColors();

    const showTab = (tab) => {
      clearChartsAndTimers();
      main.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));

      if (tab === "course") {
        if (!data.students.length) {
          body.innerHTML = `<div class="banner info">No data available.</div>`;
          return;
        }
        body.innerHTML = `
          <div class="charts-grid">
            <div class="card chart-card"><div class="chart-title">Student Distribution by Course and Year</div><div class="chart-box"><canvas id="ana-cy"></canvas></div></div>
            <div class="card chart-card"><div class="chart-title">Student Distribution by Division</div><div class="chart-box"><canvas id="ana-cd"></canvas></div></div>
          </div>`;

        const courses = [...new Set(data.students.map((s) => s.course))];
        const years = [...new Set(data.students.map((s) => s.year))];
        const divs = [...new Set(data.students.map((s) => s.division))];

        state.chartInstances.push(
          new Chart(body.querySelector("#ana-cy"), {
            type: "bar",
            data: {
              labels: courses,
              datasets: years.map((yr, i) => ({
                label: yr,
                data: courses.map((c) => data.students.filter((s) => s.course === c && s.year === yr).length),
                backgroundColor: colors.palette[i % colors.palette.length],
                borderRadius: 5,
              })),
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { labels: { color: colors.text } } },
              scales: {
                x: { ticks: { color: colors.text }, grid: { color: colors.grid } },
                y: { ticks: { color: colors.text, precision: 0 }, grid: { color: colors.grid }, beginAtZero: true },
              },
            },
          })
        );

        state.chartInstances.push(
          new Chart(body.querySelector("#ana-cd"), {
            type: "bar",
            data: {
              labels: courses,
              datasets: divs.map((dv, i) => ({
                label: `Div ${dv}`,
                data: courses.map((c) => data.students.filter((s) => s.course === c && s.division === dv).length),
                backgroundColor: colors.palette[(i + 3) % colors.palette.length],
                borderRadius: 5,
              })),
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { labels: { color: colors.text } } },
              scales: {
                x: { ticks: { color: colors.text }, grid: { color: colors.grid } },
                y: { ticks: { color: colors.text, precision: 0 }, grid: { color: colors.grid }, beginAtZero: true },
              },
            },
          })
        );
      } else if (tab === "teacher") {
        if (!data.teacher_stats.length) {
          body.innerHTML = `<div class="banner info">No session data yet.</div>`;
          return;
        }
        body.innerHTML = `<div class="card chart-card"><div class="chart-title">Sessions by Teacher</div><div class="chart-box"><canvas id="ana-t"></canvas></div></div>`;
        state.chartInstances.push(
          new Chart(body.querySelector("#ana-t"), {
            type: "bar",
            data: {
              labels: data.teacher_stats.map((t) => t.name),
              datasets: [{ label: "Total Sessions", data: data.teacher_stats.map((t) => t.sessions), backgroundColor: colors.palette[0], borderRadius: 6 }],
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { display: false } },
              scales: {
                x: { ticks: { color: colors.text }, grid: { color: colors.grid } },
                y: { ticks: { color: colors.text, precision: 0 }, grid: { color: colors.grid }, beginAtZero: true },
              },
            },
          })
        );
      } else if (tab === "trends") {
        if (!data.daily_trend.length) {
          body.innerHTML = `<div class="banner info">No attendance data yet.</div>`;
          return;
        }
        body.innerHTML = `<div class="card chart-card"><div class="chart-title">Daily Attendance Trend (Last 30 Days)</div><div class="chart-box"><canvas id="ana-tr"></canvas></div></div>`;
        state.chartInstances.push(
          new Chart(body.querySelector("#ana-tr"), {
            type: "line",
            data: {
              labels: data.daily_trend.map((d) => d.date),
              datasets: [{
                label: "Attendance Count",
                data: data.daily_trend.map((d) => d.count),
                borderColor: "#3b82f6",
                backgroundColor: "rgba(59, 130, 246, 0.14)",
                fill: true,
                tension: 0.3,
                pointRadius: 4,
              }],
            },
            options: {
              responsive: true,
              maintainAspectRatio: false,
              plugins: { legend: { labels: { color: colors.text } } },
              scales: {
                x: { ticks: { color: colors.text }, grid: { color: colors.grid } },
                y: { ticks: { color: colors.text, precision: 0 }, grid: { color: colors.grid }, beginAtZero: true },
              },
            },
          })
        );
      } else if (tab === "defaulters") {
        const rates = data.student_rates || [];
        const defs = rates.filter((r) => r.is_defaulter);
        body.innerHTML = `
          <div class="card stack-md">
            <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
              <span>Defaulters (&lt;75%): <strong style="color:var(--red);">${defs.length}</strong> / ${rates.length} students</span>
              <button id="adm-def-csv" class="btn btn-emerald btn-sm">📥 Export Defaulters CSV</button>
            </div>
            ${rates.length ? `
              <div class="table-wrap">
                <table>
                  <thead><tr><th>Roll No</th><th>Name</th><th>Course</th><th>Attended</th><th>Total</th><th>%</th><th>Status</th></tr></thead>
                  <tbody>
                    ${rates.map((r) => `<tr>
                      <td class="mono"><strong>${escapeHtml(r.roll_number)}</strong></td>
                      <td>${escapeHtml(r.name)}</td>
                      <td>${escapeHtml(r.course)} ${escapeHtml(r.year)} ${escapeHtml(r.division)}</td>
                      <td class="mono">${r.attended_sessions}</td>
                      <td class="mono">${r.total_sessions}</td>
                      <td class="mono"><strong>${r.percentage}%</strong></td>
                      <td><span class="badge ${r.is_defaulter ? "badge-red" : "badge-emerald"}">${r.is_defaulter ? "Defaulter" : "OK"}</span></td>
                    </tr>`).join("")}
                  </tbody>
                </table>
              </div>` : `<div class="banner info">No student attendance data yet.</div>`}
          </div>
        `;
        body.querySelector("#adm-def-csv").addEventListener("click", () => {
          downloadCSV(defs.length ? defs : rates, ["roll_number", "name", "course", "year", "division", "attended_sessions", "total_sessions", "percentage", "is_defaulter"], "admin_defaulters.csv");
        });
      }
    };

    main.querySelectorAll(".tab-btn").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
    showTab("course");
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

// ═══════════════════════════════════════════════════════════════
// TIMETABLE PORTAL (Student, Teacher, Admin)
// ═══════════════════════════════════════════════════════════════

const TT_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function getTodayWeekdayName() {
  return ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date().getDay()];
}

function parseSlotStartMinutes(slot) {
  const m = String(slot || "").match(/(\d{1,2})\s*[:.]\s*(\d{2})/);
  if (!m) return 9999;
  let hr = parseInt(m[1], 10);
  const min = parseInt(m[2], 10);
  if (hr >= 1 && hr <= 6) hr += 12; // afternoon college slots like 1:30 - 2:30
  return hr * 60 + min;
}

function isSlotLiveNow(day, slot) {
  if (day !== getTodayWeekdayName()) return false;
  const parts = String(slot || "").split(/[-–]/);
  if (parts.length < 2) return false;
  const start = parseSlotStartMinutes(parts[0]);
  const end = parseSlotStartMinutes(parts[1]);
  if (start === 9999 || end === 9999) return false;
  const now = new Date();
  const cur = now.getHours() * 60 + now.getMinutes();
  return cur >= start && cur <= end;
}

function getWeekDates(weekOffset = 0) {
  const now = new Date();
  const dow = now.getDay(); // 0=Sun..6=Sat
  const diffToMon = dow === 0 ? -6 : 1 - dow;
  const mon = new Date(now.getFullYear(), now.getMonth(), now.getDate() + diffToMon + weekOffset * 7);
  const days = [];
  const shortNames = ["MON", "TUE", "WED", "THU", "FRI", "SAT"];
  const fullNames = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const pad2 = (n) => String(n).padStart(2, "0");
  for (let i = 0; i < 6; i++) {
    const d = new Date(mon.getFullYear(), mon.getMonth(), mon.getDate() + i);
    days.push({
      short: shortNames[i],
      full: fullNames[i],
      dayNum: d.getDate(),
      dateStr: `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`,
      dateObj: d,
    });
  }
  const fmtMonth = (dt) => dt.toLocaleString("en-US", { month: "short" }).toUpperCase();
  const rangeLabel = `${fmtMonth(days[0].dateObj)} ${pad2(days[0].dayNum)} - ${fmtMonth(days[5].dateObj)} ${pad2(days[5].dayNum)}, ${days[5].dateObj.getFullYear()}`;
  return { days, rangeLabel };
}

function splitTimeSlot(slot) {
  const parts = String(slot || "").split(/[-–/]/).map((s) => s.trim()).filter(Boolean);
  if (parts.length >= 2) {
    return { start: parts[0], end: `TO ${parts[1]}` };
  }
  return { start: slot || "--", end: "" };
}

function mountWeeklyTimetable(container, entries, { role = "student", highlightMine = false, attendanceRecords = [], conductedSessions = [], holidays = [] } = {}) {
  let weekOffset = 0;
  const today = getTodayWeekdayName();
  const pad2 = (n) => String(n).padStart(2, "0");
  const nowDt = new Date();
  const todayStr = `${nowDt.getFullYear()}-${pad2(nowDt.getMonth() + 1)}-${pad2(nowDt.getDate())}`;

  const holidayMap = {};
  holidays.forEach((h) => {
    if (h.holiday_date) holidayMap[h.holiday_date] = h.title || "Holiday";
  });

  // Build lookup of attended (date -> set of normalized subjects) and conducted sessions
  const attendedByDate = {};
  attendanceRecords.forEach((r) => {
    const dt = String(r.mark_time || "");
    const dPart = dt.includes("T") ? dt.split("T")[0] : dt.split(" ")[0];
    const sub = (r.subject || "").trim().toLowerCase();
    if (dPart && sub) {
      if (!attendedByDate[dPart]) attendedByDate[dPart] = new Set();
      attendedByDate[dPart].add(sub);
    }
  });

  const conductedByDate = {};
  conductedSessions.forEach((s) => {
    const dPart = s.date || "";
    const sub = (s.subject || "").trim().toLowerCase();
    if (dPart && sub) {
      if (!conductedByDate[dPart]) conductedByDate[dPart] = new Set();
      conductedByDate[dPart].add(sub);
    }
  });

  const render = () => {
    const { days, rangeLabel } = getWeekDates(weekOffset);
    const timeSlots = [...new Set(entries.map((e) => e.time_slot))].sort(
      (a, b) => parseSlotStartMinutes(a) - parseSlotStartMinutes(b)
    );

    container.innerHTML = `
      <div class="wt-shell">
        <div class="wt-topbar">
          <div class="wt-title-group">
            <div class="wt-icon-badge">🕒</div>
            <div>
              <h3 style="font-size:1.18rem;">Weekly Timetable</h3>
              <p class="section-sub">Track and manage your upcoming schedule</p>
            </div>
          </div>
          <div class="wt-nav-group">
            <button type="button" class="wt-nav-btn" id="wt-prev">◀ Prev</button>
            <button type="button" class="wt-nav-btn today-btn" id="wt-today">Today</button>
            <button type="button" class="wt-nav-btn" id="wt-next">Next ▶</button>
          </div>
        </div>

        <div class="wt-week-pill-wrap">
          <div class="wt-week-pill">📅 ${escapeHtml(rangeLabel)}</div>
        </div>

        ${
          entries.length
            ? `<div class="wt-grid-wrap">
                <table class="wt-table">
                  <thead>
                    <tr>
                      <th>TIME</th>
                      ${days
                        .map(
                          (d) => `<th class="${d.dateStr === todayStr ? "wt-today-col" : ""}">
                            ${d.short}<span class="wt-day-num">${d.dayNum}</span>
                          </th>`
                        )
                        .join("")}
                    </tr>
                  </thead>
                  <tbody>
                    ${timeSlots
                      .map((slot) => {
                        const { start, end } = splitTimeSlot(slot);
                        return `
                        <tr>
                          <td class="wt-time-cell">
                            <div class="wt-time-start">${escapeHtml(start)}</div>
                            ${end ? `<div class="wt-time-end">${escapeHtml(end)}</div>` : ""}
                          </td>
                          ${days
                            .map((d) => {
                              const cellItems = entries.filter((e) => e.time_slot === slot && e.day_of_week === d.full);
                              if (!cellItems.length) {
                                return `<td class="${d.dateStr === todayStr ? "wt-today-col" : ""}"><div class="wt-empty">EMPTY</div></td>`;
                              }
                              return `<td class="${d.dateStr === todayStr ? "wt-today-col" : ""}">
                                ${cellItems
                                  .map((item) => {
                                    let cardCls = "upcoming";
                                    let statusText = item.lecture_type || "Lecture";
                                    let statusCls = "upcoming";

                                    if (holidayMap[d.dateStr]) {
                                      cardCls = "not-taken";
                                      statusCls = "not-taken";
                                      statusText = `🏖️ ${holidayMap[d.dateStr]}`;
                                    } else if (role === "student") {
                                      const subLow = (item.subject || "").trim().toLowerCase();
                                      const daySet = attendedByDate[d.dateStr];
                                      const condSet = conductedByDate[d.dateStr];
                                      const isPresent = daySet && [...daySet].some((s) => s === subLow || s.includes(subLow) || subLow.includes(s));
                                      const wasConducted = condSet && [...condSet].some((s) => s === subLow || s.includes(subLow) || subLow.includes(s));
                                      if (isPresent) {
                                        cardCls = "present";
                                        statusCls = "present";
                                        statusText = "PRESENT";
                                      } else if (wasConducted && d.dateStr <= todayStr) {
                                        cardCls = "absent";
                                        statusCls = "absent";
                                        statusText = "ABSENT";
                                      } else if (d.dateStr < todayStr) {
                                        cardCls = "not-taken";
                                        statusCls = "not-taken";
                                        statusText = "NOT TAKEN";
                                      } else {
                                        cardCls = "upcoming";
                                        statusCls = "upcoming";
                                        statusText = d.dateStr === todayStr ? "TODAY" : "UPCOMING";
                                      }
                                    } else if (role === "teacher" && highlightMine) {
                                      if (item.is_mine) {
                                        cardCls = "mine";
                                        statusCls = "mine";
                                        statusText = "★ MY LECTURE";
                                      } else {
                                        cardCls = "other";
                                        statusCls = "upcoming";
                                        statusText = item.lecture_type || "Lecture";
                                      }
                                    } else {
                                      cardCls = "upcoming";
                                      statusCls = "upcoming";
                                      statusText = item.lecture_type || "Lecture";
                                    }

                                    return `
                                    <div class="wt-card ${cardCls}">
                                      <div class="wt-card-title">${escapeHtml(item.subject)}</div>
                                      <div class="wt-card-line">🎓 ${escapeHtml(item.course)} · ${escapeHtml(item.year)} · Div ${escapeHtml(item.division)}</div>
                                      <div class="wt-card-line">📍 ${escapeHtml(item.room || "Classroom")}${item.lecture_type && item.lecture_type !== "Lecture" ? ` (${escapeHtml(item.lecture_type)})` : ""}</div>
                                      <div class="wt-card-line">👨‍🏫 ${escapeHtml(item.teacher_name || item.faculty_name || "TBA")}</div>
                                      <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-top:2px;">
                                        <span class="wt-status-pill ${statusCls}">${escapeHtml(statusText)}</span>
                                        ${role === "teacher" && item.is_mine ? `<button type="button" class="btn btn-primary btn-sm tt-start-btn" style="padding:2px 8px;font-size:0.68rem;" data-course="${escapeHtml(item.course)}" data-year="${escapeHtml(item.year)}" data-div="${escapeHtml(item.division)}" data-sub="${escapeHtml(item.subject)}">🚀 Start</button>` : ""}
                                      </div>
                                    </div>`;
                                  })
                                  .join("")}
                              </td>`;
                            })
                            .join("")}
                        </tr>`;
                      })
                      .join("")}
                  </tbody>
                </table>
              </div>`
            : `<div class="banner info"><span>📭</span><span>No timetable entries uploaded yet.</span></div>`
        }
      </div>
    `;

    container.querySelector("#wt-prev").addEventListener("click", () => { weekOffset -= 1; render(); });
    container.querySelector("#wt-today").addEventListener("click", () => { weekOffset = 0; render(); });
    container.querySelector("#wt-next").addEventListener("click", () => { weekOffset += 1; render(); });
    container.querySelectorAll(".tt-start-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.prefillSession = {
          course: btn.dataset.course,
          year: btn.dataset.year,
          division: btn.dataset.div,
          subject: btn.dataset.sub,
        };
        navigateTo("teacher-start");
      });
    });
  };

  render();
}

async function renderStudentTimetable(main) {
  try {
    const [ttData, attData] = await Promise.all([
      api("/api/student/timetable"),
      api("/api/student/attendance").catch(() => ({ records: [] })),
    ]);
    const ci = ttData.class_info || {};
    main.innerHTML = `
      <div class="banner info mb-1">
        <span>🎓</span>
        <span>Class Timetable for <strong>${escapeHtml(ci.course)} — ${escapeHtml(ci.year)} Division ${escapeHtml(ci.division)}</strong></span>
      </div>
      <div id="stu-wt-host"></div>
    `;
    mountWeeklyTimetable(main.querySelector("#stu-wt-host"), ttData.entries || [], {
      role: "student",
      attendanceRecords: attData.records || [],
      conductedSessions: ttData.conducted_sessions || [],
      holidays: ttData.holidays || [],
    });
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderTeacherTimetable(main) {
  try {
    const data = await api("/api/teacher/timetable");
    const allEntries = data.entries || [];
    const classes = ["All Classes", ...new Set(allEntries.map((e) => `${e.course} — ${e.year} ${e.division}`))];

    main.innerHTML = `
      <div class="card mb-1">
        <div class="form-grid-2" style="align-items:end;">
          <div class="form-group">
            <label for="tt-teach-class">Filter by Class</label>
            <select id="tt-teach-class">${classes.map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select>
          </div>
          <div class="form-group">
            <label>View Mode</label>
            <div class="chip-row" style="margin-top:0;">
              <button type="button" id="tt-mode-full" class="chip active">🗓️ Full Class (Highlight Mine)</button>
              <button type="button" id="tt-mode-mine" class="chip">★ Only My Lectures</button>
            </div>
          </div>
        </div>
      </div>
      <div id="tt-teach-host"></div>
    `;

    const clsSel = main.querySelector("#tt-teach-class");
    const fullBtn = main.querySelector("#tt-mode-full");
    const mineBtn = main.querySelector("#tt-mode-mine");
    const host = main.querySelector("#tt-teach-host");
    let onlyMine = false;

    const render = () => {
      fullBtn.classList.toggle("active", !onlyMine);
      mineBtn.classList.toggle("active", onlyMine);
      const filtered = allEntries.filter((e) => {
        if (clsSel.value !== "All Classes" && `${e.course} — ${e.year} ${e.division}` !== clsSel.value) return false;
        if (onlyMine && !e.is_mine) return false;
        return true;
      });
      mountWeeklyTimetable(host, filtered, { role: "teacher", highlightMine: true, holidays: data.holidays || [] });
    };

    clsSel.addEventListener("change", render);
    fullBtn.addEventListener("click", () => { onlyMine = false; render(); });
    mineBtn.addEventListener("click", () => { onlyMine = true; render(); });
    render();
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

async function renderAdminTimetable(main) {
  try {
    const [opts, { teachers }] = await Promise.all([api("/api/admin/options"), api("/api/admin/teachers")]);

    main.innerHTML = `
      <div class="tabs-bar">
        <button class="tab-btn active" data-tab="view">🗓️ View &amp; Manage</button>
        <button class="tab-btn" data-tab="upload">📤 Upload PDF / CSV</button>
        <button class="tab-btn" data-tab="add">➕ Add Class Slot</button>
        <button class="tab-btn" data-tab="holidays">🏖️ Holidays</button>
      </div>
      <div id="adm-tt-body"></div>
    `;

    const body = main.querySelector("#adm-tt-body");

    const showTab = async (tab) => {
      main.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));

      if (tab === "view") {
        const { entries } = await api("/api/admin/timetable");
        const courses = ["All", ...new Set([...opts.courses, ...entries.map((e) => e.course)])];
        const years = ["All", ...new Set([...opts.years, ...entries.map((e) => e.year)])];
        const divs = ["All", ...new Set([...opts.divisions, ...entries.map((e) => e.division)])];

        body.innerHTML = `
          <div class="card mb-1">
            <div class="form-grid-3">
              <div class="form-group"><label>Course</label><select id="tt-f-c">${courses.map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select></div>
              <div class="form-group"><label>Year</label><select id="tt-f-y">${years.map((y) => `<option>${escapeHtml(y)}</option>`).join("")}</select></div>
              <div class="form-group"><label>Division</label><select id="tt-f-d">${divs.map((d) => `<option>${escapeHtml(d)}</option>`).join("")}</select></div>
            </div>
          </div>
          <div id="tt-grid-host"></div>
          <div class="card mt-1">
            <h3 style="margin-bottom:0.9rem;">📋 All Slots (Edit / Assign Teacher)</h3>
            <div id="tt-list-host" class="table-wrap"></div>
          </div>
        `;

        const cSel = body.querySelector("#tt-f-c");
        const ySel = body.querySelector("#tt-f-y");
        const dSel = body.querySelector("#tt-f-d");

        const renderFiltered = () => {
          const filtered = entries.filter(
            (e) =>
              (cSel.value === "All" || e.course === cSel.value) &&
              (ySel.value === "All" || e.year === ySel.value) &&
              (dSel.value === "All" || e.division === dSel.value)
          );
          mountWeeklyTimetable(body.querySelector("#tt-grid-host"), filtered, { role: "admin" });
          const listHost = body.querySelector("#tt-list-host");
          if (!filtered.length) {
            listHost.innerHTML = `<div style="padding:1rem;color:var(--text-secondary);">No timetable slots match the filters.</div>`;
            return;
          }
          listHost.innerHTML = `
            <table>
              <thead><tr><th>Class</th><th>Day</th><th>Time</th><th>Subject</th><th>Type</th><th>Assigned Teacher</th><th>Room</th><th>Actions</th></tr></thead>
              <tbody>
                ${filtered
                  .map(
                    (e) => `<tr>
                      <td>${escapeHtml(e.course)} (${escapeHtml(e.year)} ${escapeHtml(e.division)})</td>
                      <td><strong>${escapeHtml(e.day_of_week)}</strong></td>
                      <td class="mono">${escapeHtml(e.time_slot)}</td>
                      <td><strong>${escapeHtml(e.subject)}</strong></td>
                      <td><span class="badge badge-purple">${escapeHtml(e.lecture_type || "Lecture")}</span></td>
                      <td>${escapeHtml(e.teacher_name || e.faculty_name || "Unassigned")}</td>
                      <td>${escapeHtml(e.room || "-")}</td>
                      <td style="white-space:nowrap;">
                        <button class="btn btn-ghost btn-sm tt-edit-btn" data-id="${e.id}">✏️ Edit / Assign</button>
                        <button class="btn btn-danger-soft btn-sm tt-del-btn" data-id="${e.id}">🗑️</button>
                      </td>
                    </tr>`
                  )
                  .join("")}
              </tbody>
            </table>`;

          listHost.querySelectorAll(".tt-del-btn").forEach((btn) => {
            btn.addEventListener("click", async () => {
              await api(`/api/admin/timetable/${btn.dataset.id}`, { method: "DELETE" });
              showToast("Timetable slot deleted", "success");
              showTab("view");
            });
          });

          listHost.querySelectorAll(".tt-edit-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
              const e = entries.find((x) => String(x.id) === btn.dataset.id);
              if (!e) return;
              openModal(
                "✏️ Edit Slot & Assign Teacher",
                `${e.course} (${e.year} ${e.division})`,
                `
                  <form id="tt-edit-form" class="form-stack">
                    <div class="form-grid-2">
                      <div class="form-group">
                        <label>Day</label>
                        <select id="tte-day">${TT_DAYS.map((d) => `<option ${d === e.day_of_week ? "selected" : ""}>${d}</option>`).join("")}</select>
                      </div>
                      <div class="form-group"><label>Time Slot</label><input id="tte-time" value="${escapeHtml(e.time_slot)}" required /></div>
                    </div>
                    <div class="form-grid-3">
                      <div class="form-group"><label>Subject</label><input id="tte-sub" value="${escapeHtml(e.subject)}" required /></div>
                      <div class="form-group">
                        <label>Type</label>
                        <select id="tte-type">
                          ${["Lecture", "Lab", "Tutorial"].map((lt) => `<option ${(e.lecture_type || "Lecture") === lt ? "selected" : ""}>${lt}</option>`).join("")}
                        </select>
                      </div>
                      <div class="form-group"><label>Room / Seat</label><input id="tte-room" value="${escapeHtml(e.room || "")}" placeholder="e.g., Lab 101" /></div>
                    </div>
                    <div class="form-group">
                      <label>Assign Registered Teacher</label>
                      <select id="tte-tid">
                        <option value="">-- Select Teacher (Optional) --</option>
                        ${teachers.map((t) => `<option value="${t.id}" ${String(t.id) === String(e.teacher_db_id) ? "selected" : ""}>${escapeHtml(t.name)} (${escapeHtml(t.teacher_id)})</option>`).join("")}
                      </select>
                    </div>
                    <div class="form-group">
                      <label>Display Faculty Name</label>
                      <input id="tte-fac" value="${escapeHtml(e.faculty_name || "")}" placeholder="e.g., Mr. Praveen Goggi" />
                    </div>
                    <button type="submit" class="btn btn-primary btn-full">💾 Save Changes</button>
                  </form>
                `
              );
              document.getElementById("tt-edit-form").addEventListener("submit", async (ev) => {
                ev.preventDefault();
                await api(`/api/admin/timetable/${e.id}`, {
                  method: "PUT",
                  body: JSON.stringify({
                    day_of_week: document.getElementById("tte-day").value,
                    time_slot: document.getElementById("tte-time").value,
                    subject: document.getElementById("tte-sub").value,
                    lecture_type: document.getElementById("tte-type").value,
                    room: document.getElementById("tte-room").value,
                    teacher_db_id: document.getElementById("tte-tid").value || null,
                    faculty_name: document.getElementById("tte-fac").value,
                  }),
                });
                closeModal();
                showToast("Timetable slot updated!", "success");
                showTab("view");
              });
            });
          });
        };
        [cSel, ySel, dSel].forEach((el) => el.addEventListener("change", renderFiltered));
        renderFiltered();
      } else if (tab === "upload") {
        body.innerHTML = `
          <div class="charts-grid">
            <div class="card stack-md">
              <div>
                <h3>📄 Upload Timetable PDF</h3>
                <p class="section-sub">Automatically extracts the weekly table &amp; faculty mapping from PDF</p>
              </div>
              <div class="form-grid-3">
                <div class="form-group"><label>Course</label><select id="ttp-c">${opts.courses.map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Year</label><select id="ttp-y">${opts.years.map((y) => `<option>${escapeHtml(y)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Division</label><select id="ttp-d">${opts.divisions.map((d) => `<option>${escapeHtml(d)}</option>`).join("")}</select></div>
              </div>
              <div class="form-group">
                <label for="ttp-file">Select PDF File</label>
                <input id="ttp-file" type="file" accept=".pdf,application/pdf" />
              </div>
              <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;cursor:pointer;">
                <input type="checkbox" id="ttp-replace" checked /> Replace existing timetable for this class
              </label>
              <button type="button" id="ttp-btn" class="btn btn-primary btn-full">📄 Extract &amp; Import PDF</button>
              <div id="ttp-status"></div>
            </div>

            <div class="card stack-md">
              <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
                <div>
                  <h3>📤 Upload Timetable CSV</h3>
                  <p class="section-sub">Columns: <span class="mono">day,time_slot,subject,faculty_name,room</span></p>
                </div>
                <button type="button" id="ttc-sample" class="btn btn-ghost btn-sm">📥 Sample CSV</button>
              </div>
              <div class="form-grid-3">
                <div class="form-group"><label>Course</label><select id="ttc-c">${opts.courses.map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Year</label><select id="ttc-y">${opts.years.map((y) => `<option>${escapeHtml(y)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Division</label><select id="ttc-d">${opts.divisions.map((d) => `<option>${escapeHtml(d)}</option>`).join("")}</select></div>
              </div>
              <div class="form-group">
                <label for="ttc-file">Select CSV File</label>
                <input id="ttc-file" type="file" accept=".csv,text/csv" />
              </div>
              <label style="display:flex;align-items:center;gap:8px;font-size:0.86rem;cursor:pointer;">
                <input type="checkbox" id="ttc-replace" checked /> Replace existing timetable for this class
              </label>
              <button type="button" id="ttc-btn" class="btn btn-emerald btn-full">📤 Import CSV</button>
              <div id="ttc-status"></div>
            </div>
          </div>
        `;

        body.querySelector("#ttp-btn").addEventListener("click", async () => {
          const f = body.querySelector("#ttp-file").files?.[0];
          if (!f) {
            showToast("Please select a PDF file", "warning");
            return;
          }
          const btn = body.querySelector("#ttp-btn");
          btn.disabled = true;
          try {
            const dataUrl = await new Promise((resolve, reject) => {
              const r = new FileReader();
              r.onload = () => resolve(r.result);
              r.onerror = reject;
              r.readAsDataURL(f);
            });
            const res = await api("/api/admin/timetable/upload-pdf", {
              method: "POST",
              body: JSON.stringify({
                pdf_base64: dataUrl,
                course: body.querySelector("#ttp-c").value,
                year: body.querySelector("#ttp-y").value,
                division: body.querySelector("#ttp-d").value,
                replace_existing: body.querySelector("#ttp-replace").checked,
              }),
            });
            showToast(res.message, "success");
            body.querySelector("#ttp-status").innerHTML = `<div class="banner success"><span>✅</span><span>${escapeHtml(res.message)}</span></div>`;
          } catch (err) {
            showToast(err.message, "error");
            body.querySelector("#ttp-status").innerHTML = `<div class="banner error"><span>❌</span><span>${escapeHtml(err.message)}</span></div>`;
          } finally {
            btn.disabled = false;
          }
        });

        body.querySelector("#ttc-sample").addEventListener("click", () => {
          downloadCSV(
            [
              { day: "Monday", time_slot: "10:30-11:30", subject: "RM", faculty_name: "Dr. Omkar Barve", room: "Room 101" },
              { day: "Tuesday", time_slot: "8:00-9:00", subject: "Gen AI", faculty_name: "Mr. Praveen Goggi", room: "Lab 2" },
            ],
            ["day", "time_slot", "subject", "faculty_name", "room"],
            "timetable_sample.csv"
          );
        });

        body.querySelector("#ttc-btn").addEventListener("click", async () => {
          const f = body.querySelector("#ttc-file").files?.[0];
          if (!f) {
            showToast("Please select a CSV file", "warning");
            return;
          }
          const text = await f.text();
          const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
          if (lines.length < 2) {
            showToast("CSV must have a header and at least 1 row", "error");
            return;
          }
          const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
          const rows = lines.slice(1).map((line) => {
            const cols = line.split(",").map((c) => c.trim());
            const obj = {};
            headers.forEach((h, i) => { obj[h] = cols[i] || ""; });
            return obj;
          });
          try {
            const res = await api("/api/admin/timetable/upload-csv", {
              method: "POST",
              body: JSON.stringify({
                entries: rows,
                course: body.querySelector("#ttc-c").value,
                year: body.querySelector("#ttc-y").value,
                division: body.querySelector("#ttc-d").value,
                replace_existing: body.querySelector("#ttc-replace").checked,
              }),
            });
            showToast(res.message, "success");
            body.querySelector("#ttc-status").innerHTML = `<div class="banner success"><span>✅</span><span>${escapeHtml(res.message)}</span></div>`;
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      } else if (tab === "add") {
        body.innerHTML = `
          <div class="card" style="max-width:760px;">
            <form id="tt-add-form" class="form-stack">
              <div class="form-grid-3">
                <div class="form-group"><label>Course</label><select name="course">${opts.courses.map((c) => `<option>${escapeHtml(c)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Year</label><select name="year">${opts.years.map((y) => `<option>${escapeHtml(y)}</option>`).join("")}</select></div>
                <div class="form-group"><label>Division</label><select name="division">${opts.divisions.map((d) => `<option>${escapeHtml(d)}</option>`).join("")}</select></div>
              </div>
              <div class="form-grid-2">
                <div class="form-group"><label>Day</label><select name="day_of_week">${TT_DAYS.map((d) => `<option>${d}</option>`).join("")}</select></div>
                <div class="form-group"><label>Time Slot</label><input name="time_slot" placeholder="e.g., 10:30 - 11:30" required /></div>
                <div class="form-group"><label>Subject</label><input name="subject" placeholder="e.g., Gen AI" required /></div>
                <div class="form-group"><label>Lecture Type</label><select name="lecture_type"><option>Lecture</option><option>Lab</option><option>Tutorial</option></select></div>
              </div>
              <div class="form-grid-3">
                <div class="form-group"><label>Room / Seat (Optional)</label><input name="room" placeholder="e.g., Lab 101" /></div>
                <div class="form-group">
                  <label>Assign Teacher</label>
                  <select name="teacher_db_id">
                    <option value="">-- Optional --</option>
                    ${teachers.map((t) => `<option value="${t.id}">${escapeHtml(t.name)} (${escapeHtml(t.teacher_id)})</option>`).join("")}
                  </select>
                </div>
                <div class="form-group"><label>Faculty Display Name</label><input name="faculty_name" placeholder="e.g., Mr. Praveen Goggi" /></div>
              </div>
              <button type="submit" class="btn btn-primary btn-full">➕ Add Timetable Slot</button>
            </form>
          </div>
        `;
        body.querySelector("#tt-add-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const payload = Object.fromEntries(new FormData(e.target).entries());
          try {
            const res = await api("/api/admin/timetable", { method: "POST", body: JSON.stringify(payload) });
            showToast(res.message, "success");
            showTab("view");
          } catch (err) {
            showToast(err.message, "error");
          }
        });
      } else if (tab === "holidays") {
        const { holidays } = await api("/api/admin/holidays");
        body.innerHTML = `
          <div class="card stack-md" style="max-width:720px;">
            <h3>🏖️ College Holidays / No-Class Days</h3>
            <form id="hol-form" class="form-grid-3" style="align-items:end;">
              <div class="form-group"><label>Date</label><input id="hol-date" type="date" required /></div>
              <div class="form-group"><label>Holiday Title</label><input id="hol-title" placeholder="e.g., Diwali Break" required /></div>
              <button type="submit" class="btn btn-primary">➕ Add Holiday</button>
            </form>
            ${
              holidays.length
                ? `<div class="table-wrap"><table>
                    <thead><tr><th>Date</th><th>Holiday</th><th>Action</th></tr></thead>
                    <tbody>
                      ${holidays.map((h) => `<tr>
                        <td class="mono"><strong>${escapeHtml(h.holiday_date)}</strong></td>
                        <td>${escapeHtml(h.title)}</td>
                        <td><button type="button" class="btn btn-danger-soft btn-sm hol-del" data-date="${escapeHtml(h.holiday_date)}">🗑️</button></td>
                      </tr>`).join("")}
                    </tbody>
                  </table></div>`
                : `<div class="banner info">No holidays configured yet.</div>`
            }
          </div>
        `;
        body.querySelector("#hol-form").addEventListener("submit", async (e) => {
          e.preventDefault();
          const res = await api("/api/admin/holidays", {
            method: "POST",
            body: JSON.stringify({
              holiday_date: body.querySelector("#hol-date").value,
              title: body.querySelector("#hol-title").value,
            }),
          });
          showToast(res.message, "success");
          showTab("holidays");
        });
        body.querySelectorAll(".hol-del").forEach((b) => {
          b.addEventListener("click", async () => {
            await api(`/api/admin/holidays?date=${encodeURIComponent(b.dataset.date)}`, { method: "DELETE" });
            showToast("Holiday removed", "success");
            showTab("holidays");
          });
        });
      }
    };

    main.querySelectorAll(".tab-btn").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
    showTab("view");
  } catch (err) {
    main.innerHTML = `<div class="banner error">❌ ${escapeHtml(err.message)}</div>`;
  }
}

// ── Bootstrap ──────────────────────────────────────────────────

document.addEventListener("DOMContentLoaded", async () => {
  initTheme();
  startClock();

  document.getElementById("auth-theme-toggle").addEventListener("click", toggleTheme);
  document.getElementById("app-theme-toggle").addEventListener("click", toggleTheme);
  document.getElementById("change-pw-btn")?.addEventListener("click", openChangePasswordModal);
  document.getElementById("logout-btn").addEventListener("click", handleLogout);
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/static/sw.js").catch(() => {});
  }
  document.getElementById("modal-close").addEventListener("click", closeModal);
  document.getElementById("modal-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop") closeModal();
  });
  document.getElementById("refresh-view-btn").addEventListener("click", () => {
    if (state.activeRoute) navigateTo(state.activeRoute);
  });
  document.getElementById("mobile-menu-btn").addEventListener("click", () => {
    document.getElementById("sidebar").classList.add("open");
    document.getElementById("sidebar-overlay").classList.remove("hidden");
  });
  document.getElementById("sidebar-overlay").addEventListener("click", closeMobileSidebar);

  document.querySelectorAll(".role-tab").forEach((btn) => {
    btn.addEventListener("click", () => setRoleTab(btn.dataset.role));
  });

  document.getElementById("toggle-login-pw").addEventListener("click", () => {
    const inp = document.getElementById("login-password");
    inp.type = inp.type === "password" ? "text" : "password";
  });

  document.getElementById("login-form").addEventListener("submit", handleLoginSubmit);

  try {
    const me = await api("/api/auth/me");
    state.user = me.authenticated ? me.user : null;
  } catch {
    state.user = null;
  }
  renderAuthOrApp();
});

