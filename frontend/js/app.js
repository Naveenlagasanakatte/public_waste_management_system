/**
 * Tumakuru City Corporation & Smart City Mission (ತುಮಕೂರು ಮಹಾನಗರ ಪಾಲಿಕೆ)
 * Command Center Realtime Application, GIS Mapping, Analytics & Dispatch Engine
 * Coordinates: 13.3392° N, 77.1018° E
 */

// Global Application State
const cityState = {
  authenticatedUser: null,
  authToken: localStorage.getItem("swms_auth_token") || null,
  activeTab: "tab-gis-map",
  currentInspectedSite: "SITE_TUM_001",
  audioEnabled: true,
  sitesDirectory: {},
  readings: {},
  fleet: [],
  alerts: [],
  threshold: 80,
  map: null,
  currentTileLayer: null,
  currentTileLabelLayer: null,
  markers: {},
  truckMarkers: {},
  hourlyChart: null,
  hasLoadedOverview: false,
  overviewInterval: null
};

function authHeaders(headers = {}) {
  if (!cityState.authToken) return headers;
  return { ...headers, Authorization: `Bearer ${cityState.authToken}` };
}

function getFillValue(reading) {
  return typeof reading?.fill_percent === "number" && Number.isFinite(reading.fill_percent)
    ? reading.fill_percent
    : null;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;"
  })[character]);
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, options);
  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    throw new Error(data?.detail || `Request failed (${response.status}).`);
  }
  return data;
}

function setDataStatus(message, state = "ready") {
  const status = document.getElementById("dataStatusMessage");
  const banner = document.querySelector(".data-status-banner");
  const retryButton = document.getElementById("btnRetryOverview");
  if (status) status.textContent = message;
  if (banner) banner.dataset.state = state;
  if (retryButton) retryButton.hidden = state !== "error";
}

// Web Audio API Alert Chime
class MunicipalAudio {
  constructor() {
    this.ctx = null;
  }
  init() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) this.ctx = new AudioCtx();
    }
  }
  playBreachAlert() {
    if (!cityState.audioEnabled) return;
    try {
      this.init();
      if (!this.ctx) return;
      if (this.ctx.state === 'suspended') this.ctx.resume();

      const now = this.ctx.currentTime;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(980, now);
      osc.frequency.exponentialRampToValueAtTime(440, now + 0.4);

      gain.gain.setValueAtTime(0.35, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);

      osc.connect(gain);
      gain.connect(this.ctx.destination);

      osc.start(now);
      osc.stop(now + 0.4);
    } catch (e) {
      console.warn("Audio chime prevented:", e);
    }
  }
}
const sfx = new MunicipalAudio();

// ---------------------------------------------------------------------------
// INITIALIZATION & AUTH CHECK
// ---------------------------------------------------------------------------
document.addEventListener("DOMContentLoaded", async () => {
  initAuthSystem();
  initTabs();
  initAudioToggle();
  initReportExport();
  const retryOverview = document.getElementById("btnRetryOverview");
  if (retryOverview) retryOverview.addEventListener("click", fetchCityOverview);
  
  // Check if staff is logged in
  if (cityState.authToken) {
    await verifyStaffSession();
  } else {
    showLoginOverlay();
  }

  // Load initial city data
  await fetchCityOverview();
  
  // Initialize GIS Map and Charts
  initGisMap();
  initAnalyticsCharts();
  
  // Connect Realtime WebSocket Bridge
  initWebSocket();
  
  // Hardware selector change listener
  const hwSelect = document.getElementById("hardwareSiteSelect");
  if (hwSelect) {
    hwSelect.addEventListener("change", (e) => {
      cityState.currentInspectedSite = e.target.value;
      renderHardwareTab();
    });
  }

  // Basemap style switcher
  const mapSelect = document.getElementById("mapBasemapSelect");
  if (mapSelect) {
    mapSelect.addEventListener("change", (e) => {
      switchBasemap(e.target.value);
    });
  }

  // Quick Action Buttons
  const btnSurge = document.getElementById("btnSimulateCitySurge");
  if (btnSurge) {
    btnSurge.addEventListener("click", async () => {
      try {
        await fetchJson("/api/simulator/city-surge", {
          method: "POST",
          headers: authHeaders()
        });
        await fetchCityOverview();
        alert("Prototype surge simulation completed.");
      } catch (e) {
        alert(`Could not run the prototype surge simulation: ${e.message}`);
      }
    });
  }

  const btnOptimize = document.getElementById("btnOptimizeAllRoutes");
  if (btnOptimize) {
    btnOptimize.addEventListener("click", () => {
      optimizeFleetRoutes();
    });
  }

  const btnRefreshAnalytics = document.getElementById("btnRefreshAnalytics");
  if (btnRefreshAnalytics) {
    btnRefreshAnalytics.addEventListener("click", () => {
      loadHourlyAnalyticsData();
    });
  }
});

// ---------------------------------------------------------------------------
// AUTH TAB SWITCH — global so inline onclick="switchAuthTab()" works
// ---------------------------------------------------------------------------
function switchAuthTab(tab) {
  const loginPanel    = document.getElementById("loginPanel");
  const registerPanel = document.getElementById("registerPanel");
  const tabLogin      = document.getElementById("tabBtnLogin");
  const tabRegister   = document.getElementById("tabBtnRegister");
  const card          = document.getElementById("loginCardContainer");

  if (tab === "register") {
    loginPanel.style.display    = "none";
    registerPanel.style.display = "block";
    tabLogin.classList.remove("active");
    tabRegister.classList.add("active");
    if (card) card.classList.add("register-mode");
  } else {
    loginPanel.style.display    = "block";
    registerPanel.style.display = "none";
    tabLogin.classList.add("active");
    tabRegister.classList.remove("active");
    if (card) card.classList.remove("register-mode");
  }
}

// ---------------------------------------------------------------------------
// TUMAKURU MUNICIPAL STAFF AUTHENTICATION SYSTEM
// ---------------------------------------------------------------------------
function initAuthSystem() {
  const loginForm = document.getElementById("staffLoginForm");
  const loginOverlay = document.getElementById("staffLoginOverlay");
  const loginErr = document.getElementById("loginErrorMessage");
  const btnTogglePwd = document.getElementById("btnTogglePassword");
  const pwdInput = document.getElementById("loginPassword");
  const btnLogout = document.getElementById("btnLogoutStaff");

  // Show/Hide Password
  if (btnTogglePwd && pwdInput) {
    btnTogglePwd.addEventListener("click", () => {
      const isPwd = pwdInput.type === "password";
      pwdInput.type = isPwd ? "text" : "password";
      btnTogglePwd.textContent = isPwd ? "🙈" : "👁️";
      btnTogglePwd.setAttribute("aria-label", isPwd ? "Hide password" : "Show password");
      btnTogglePwd.setAttribute("aria-pressed", String(isPwd));
    });
  }

  // ---------------------------------------------------------------------------
  // Core login function — called by both form submit AND demo chip buttons
  // ---------------------------------------------------------------------------
  async function performLogin(userId, password) {
    // Show loading state
    const btnSubmit = document.getElementById("btnSubmitLogin");
    if (btnSubmit) { btnSubmit.disabled = true; btnSubmit.textContent = "Authenticating…"; }
    if (loginErr) loginErr.style.display = "none";

    try {
      const resp = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_id: userId, password: password })
      });

      if (!resp.ok) {
        if (loginErr) loginErr.style.display = "block";
        if (btnSubmit) { btnSubmit.disabled = false; btnSubmit.innerHTML = "<span>🔒</span> Authenticate & Enter Command Center"; }
        return;
      }

      const data = await resp.json();
      cityState.authToken = data.token;
      cityState.authenticatedUser = data.user;
      localStorage.setItem("swms_auth_token", data.token);
      localStorage.setItem("swms_user_profile", JSON.stringify(data.user));

      if (loginErr) loginErr.style.display = "none";
      if (btnSubmit) { btnSubmit.disabled = false; btnSubmit.innerHTML = "<span>🔒</span> Authenticate & Enter Command Center"; }
      hideLoginOverlay();
      updateStaffBadgeUI(data.user);
    } catch (err) {
      console.error("Login error:", err);
      if (loginErr) loginErr.style.display = "block";
      if (btnSubmit) { btnSubmit.disabled = false; btnSubmit.innerHTML = "<span>🔒</span> Authenticate & Enter Command Center"; }
    }
  }

  // Submit Login Form — reads from DOM fields
  if (loginForm) {
    loginForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const userId = document.getElementById("loginUserId").value.trim();
      const password = document.getElementById("loginPassword").value;
      await performLogin(userId, password);
    });
  }

  // Register password toggle
  const btnToggleRegPwd = document.getElementById("btnToggleRegPwd");
  const regPwdInput = document.getElementById("regPassword");
  if (btnToggleRegPwd && regPwdInput) {
    btnToggleRegPwd.addEventListener("click", () => {
      const show = regPwdInput.type === "password";
      regPwdInput.type = show ? "text" : "password";
      btnToggleRegPwd.textContent = show ? "🙈" : "👁️";
      btnToggleRegPwd.setAttribute("aria-label", show ? "Hide password" : "Show password");
      btnToggleRegPwd.setAttribute("aria-pressed", String(show));
    });
  }

  // ---------------------------------------------------------------------------
  // REGISTRATION FORM HANDLER
  // ---------------------------------------------------------------------------
  const registerForm = document.getElementById("staffRegisterForm");
  const regErr = document.getElementById("registerErrorMessage");
  const regOk  = document.getElementById("registerSuccessMessage");

  if (registerForm) {
    registerForm.addEventListener("submit", async (e) => {
      e.preventDefault();

      const fullName     = document.getElementById("regFullName").value.trim();
      const corpName     = document.getElementById("regCorpName").value.trim();
      const userId       = document.getElementById("regUserId").value.trim().toLowerCase();
      const role         = document.getElementById("regRole").value;
      const city         = document.getElementById("regCity").value.trim();
      const email        = document.getElementById("regEmail").value.trim();
      const password     = document.getElementById("regPassword").value;
      const confirmPwd   = document.getElementById("regConfirmPassword").value;
      const btnReg       = document.getElementById("btnSubmitRegister");

      // Client-side validation
      if (!fullName)       { showRegError("Full name is required."); return; }
      if (!corpName)       { showRegError("Corporation / Organisation name is required."); return; }
      if (userId.length < 4) { showRegError("User ID must be at least 4 characters."); return; }
      if (password.length < 12) { showRegError("Password must be at least 12 characters."); return; }
      if (password !== confirmPwd) { showRegError("Passwords do not match."); return; }

      // Loading state
      btnReg.disabled = true;
      btnReg.textContent = "Creating account…";
      hideRegMessages();

      try {
        const resp = await fetch("/api/auth/register", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            user_id: userId,
            password: password,
            confirm_password: confirmPwd,
            full_name: fullName,
            corporation_name: corpName,
            role: role,
            city: city,
            email: email
          })
        });

        const data = await resp.json();

        if (!resp.ok) {
          showRegError(data.detail || "Registration failed. Please try again.");
          return;
        }

        // Success — store session and enter dashboard
        cityState.authToken = data.token;
        cityState.authenticatedUser = data.user;
        localStorage.setItem("swms_auth_token", data.token);
        localStorage.setItem("swms_user_profile", JSON.stringify(data.user));

        showRegSuccess(`✅ Account created! Welcome, ${data.user.name}. Entering the Command Center…`);

        setTimeout(() => {
          hideLoginOverlay();
          updateStaffBadgeUI(data.user);
        }, 1200);

      } catch (err) {
        console.error("Registration error:", err);
        showRegError("Network error. Please check your connection and try again.");
      } finally {
        btnReg.disabled = false;
        btnReg.innerHTML = "<span>🏢</span> Create Account & Sign In";
      }
    });
  }

  function showRegError(msg) {
    if (regErr) { regErr.textContent = msg; regErr.style.display = "block"; }
    if (regOk)  { regOk.style.display = "none"; }
  }
  function showRegSuccess(msg) {
    if (regOk)  { regOk.textContent = msg; regOk.style.display = "block"; }
    if (regErr) { regErr.style.display = "none"; }
  }
  function hideRegMessages() {
    if (regErr) regErr.style.display = "none";
    if (regOk)  regOk.style.display  = "none";
  }

  // Logout Button
  if (btnLogout) {
    btnLogout.addEventListener("click", async () => {
      try {
        await fetch("/api/auth/logout", {
          method: "POST",
          headers: { "Authorization": `Bearer ${cityState.authToken}` }
        });
      } catch (e) {
        console.warn("Logout request:", e);
      }
      cityState.authToken = null;
      cityState.authenticatedUser = null;
      localStorage.removeItem("swms_auth_token");
      localStorage.removeItem("swms_user_profile");
      showLoginOverlay();
    });
  }
}

async function verifyStaffSession() {
  try {
    const resp = await fetch("/api/auth/me", {
      headers: { "Authorization": `Bearer ${cityState.authToken}` }
    });
    if (resp.ok) {
      const user = await resp.json();
      cityState.authenticatedUser = user;
      hideLoginOverlay();
      updateStaffBadgeUI(user);
    } else {
      showLoginOverlay();
    }
  } catch (e) {
    showLoginOverlay();
  }
}

function showLoginOverlay() {
  const overlay = document.getElementById("staffLoginOverlay");
  if (overlay) overlay.classList.remove("hidden");
}

function hideLoginOverlay() {
  const overlay = document.getElementById("staffLoginOverlay");
  if (overlay) overlay.classList.add("hidden");
}

function updateStaffBadgeUI(user) {
  const staffName = document.getElementById("staffName");
  const staffRole = document.getElementById("staffRole");
  const staffAvatar = document.getElementById("staffAvatar");

  if (staffName) staffName.textContent = user.name || "Staff Member";
  if (staffRole) staffRole.textContent = `${user.designation || 'Staff'} (${user.badge_id || 'Staff'})`;
  if (staffAvatar) staffAvatar.textContent = user.avatar || "🏛️";
}

// ---------------------------------------------------------------------------
// TAB NAVIGATION
// ---------------------------------------------------------------------------
function initTabs() {
  const tabs = document.querySelectorAll(".nav-tab-link");
  const tabContents = [
    "tab-gis-map",
    "tab-analytics",
    "tab-hardware",
    "tab-fleet",
    "tab-qa-matrix",
    "tab-audit-logs"
  ];

  function activateTab(tab) {
      tabs.forEach(t => t.classList.remove("active"));
      tabs.forEach(t => {
        const selected = t === tab;
        t.setAttribute("aria-selected", String(selected));
        t.tabIndex = selected ? 0 : -1;
      });
      tab.classList.add("active");

      const targetId = tab.getAttribute("data-tab");
      cityState.activeTab = targetId;

      tabContents.forEach(id => {
        const el = document.getElementById(id);
        if (el) {
          el.style.display = (id === targetId) ? "block" : "none";
        }
      });

      if (targetId === "tab-gis-map" && cityState.map) {
        setTimeout(() => cityState.map.invalidateSize(), 200);
      } else if (targetId === "tab-analytics") {
        loadHourlyAnalyticsData();
      } else if (targetId === "tab-hardware") {
        renderHardwareTab();
      } else if (targetId === "tab-fleet") {
        renderFleetTab();
      } else if (targetId === "tab-audit-logs" && window.loadCSVLogs) {
        window.loadCSVLogs();
      }
  }

  tabs.forEach((tab, index) => {
    tab.addEventListener("click", () => activateTab(tab));
    tab.addEventListener("keydown", event => {
      let nextIndex = index;
      if (event.key === "ArrowRight") nextIndex = (index + 1) % tabs.length;
      else if (event.key === "ArrowLeft") nextIndex = (index - 1 + tabs.length) % tabs.length;
      else if (event.key === "Home") nextIndex = 0;
      else if (event.key === "End") nextIndex = tabs.length - 1;
      else return;

      event.preventDefault();
      tabs[nextIndex].focus();
      activateTab(tabs[nextIndex]);
    });
  });
}

function initAudioToggle() {
  const btn = document.getElementById("btnAudioToggle");
  const icon = document.getElementById("audioIcon");
  if (btn) {
    btn.addEventListener("click", () => {
      cityState.audioEnabled = !cityState.audioEnabled;
      icon.textContent = cityState.audioEnabled ? "🔊" : "🔇";
      btn.style.opacity = cityState.audioEnabled ? "1" : "0.55";
      btn.setAttribute("aria-pressed", String(cityState.audioEnabled));
      if (cityState.audioEnabled) sfx.playBreachAlert();
    });
  }
}

function initReportExport() {
  const btn = document.getElementById("btnExportReport");
  if (btn) {
    btn.addEventListener("click", () => {
      const timeStr = new Date().toLocaleString();
      const staffName = escapeHtml(cityState.authenticatedUser?.name || "Guest");
      const printWindow = window.open("", "_blank");
      if (!printWindow) {
        alert("Allow pop-ups to export the prototype report.");
        return;
      }
      printWindow.document.write(`
        <html>
        <head>
          <title>Smart Waste Management Prototype Report</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 40px; color: #111; line-height: 1.6; }
            h1 { font-size: 22px; border-bottom: 2px solid #000; padding-bottom: 8px; margin-bottom: 4px; }
            .header-meta { font-size: 13px; color: #555; margin-bottom: 25px; }
            .notice { background: #eff6ff; border: 1px solid #93c5fd; padding: 15px; border-radius: 8px; margin-bottom: 25px; }
            table { width: 100%; border-collapse: collapse; margin-top: 20px; font-size: 13px; }
            th, td { border: 1px solid #ddd; padding: 10px; text-align: left; }
            th { background: #f8fafc; font-weight: bold; }
            .badge-crit { color: #dc2626; font-weight: bold; }
            .badge-norm { color: #16a34a; font-weight: bold; }
            @media print { button { display: none; } }
          </style>
        </head>
        <body>
          <h1>Smart Waste Management Prototype Report</h1>
          <div class="header-meta">Generated: ${escapeHtml(timeStr)} &bull; User: ${staffName}</div>
          
          <div class="notice">
            <strong>Prototype data:</strong> Values come from the configured API and may be simulated. This is not an official municipal record, and physical hardware operation has not been verified.
          </div>

          <h3>Site reading summary</h3>
          <table>
            <thead>
              <tr>
                <th>Hub ID & Location</th>
                <th>Municipal Ward</th>
                <th>Organic Bin Fill</th>
                <th>Dry Bin Fill</th>
                <th>Max Fill Level</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${Object.keys(cityState.sitesDirectory).length ? Object.keys(cityState.sitesDirectory).map(id => {
                const s = cityState.sitesDirectory[id];
                const r = cityState.readings[id] || {};
                const org = getFillValue(r.organic);
                const dry = getFillValue(r.dry);
                const fills = [org, dry].filter(fill => fill !== null);
                const max = fills.length ? Math.max(...fills) : null;
                const orgDistance = Number.isFinite(r.organic?.distance_cm) ? `${r.organic.distance_cm} cm` : "—";
                const dryDistance = Number.isFinite(r.dry?.distance_cm) ? `${r.dry.distance_cm} cm` : "—";
                return `
                  <tr>
                    <td><strong>${escapeHtml(id)}</strong> - ${escapeHtml(s.name)} (${escapeHtml(s.kannada_name || '')})</td>
                    <td>${escapeHtml(s.ward || "—")}</td>
                    <td>${org === null ? "—" : `${org}%`} (${orgDistance})</td>
                    <td>${dry === null ? "—" : `${dry}%`} (${dryDistance})</td>
                    <td><strong>${max === null ? "—" : `${max}%`}</strong></td>
                    <td class="${max === null ? '' : (max >= cityState.threshold ? 'badge-crit' : 'badge-norm')}">${max === null ? 'NO READING' : (max >= cityState.threshold ? 'AT THRESHOLD' : 'BELOW THRESHOLD')}</td>
                  </tr>
                `;
              }).join("") : '<tr><td colspan="6">No site data is available.</td></tr>'}
            </tbody>
          </table>

          <div style="margin-top: 40px; border-top: 1px solid #ccc; padding-top: 20px; font-size: 12px; color: #777;">
            Prototype dashboard output only; not an official municipal record or verified hardware report.
          </div>
          <br>
          <button onclick="window.print()" style="padding: 10px 20px; font-weight: bold; background: #2563eb; color: #fff; border: none; border-radius: 6px; cursor: pointer;">Print / Save as PDF</button>
        </body>
        </html>
      `);
      printWindow.document.close();
    });
  }
}

// ---------------------------------------------------------------------------
// DATA FETCHING & SYNC
// ---------------------------------------------------------------------------
async function fetchCityOverview() {
  if (!cityState.hasLoadedOverview) {
    setDataStatus("Loading prototype API data…", "loading");
  }
  try {
    const [data, alertsData] = await Promise.all([
      fetchJson("/api/city/overview"),
      fetchJson("/api/alerts")
    ]);
    cityState.sitesDirectory = data.sites_directory || {};
    cityState.readings = data.readings || {};
    cityState.fleet = data.fleet || [];
    cityState.alerts = alertsData.history || [];
    
    updateHeaderStats(data);
    if (cityState.map) renderMapMarkers();
    renderMapSidebar();
    renderAlertFeed();
    renderHardwareTab();
    renderFleetTab();
    cityState.hasLoadedOverview = true;
    setDataStatus("Prototype API data loaded. Readings may be simulated; hardware is not verified.", "ready");
  } catch (err) {
    console.error("Failed to load Tumakuru city overview:", err);
    setDataStatus("Dashboard data could not be loaded. Check the API connection and retry.", "error");
    renderMapSidebar();
    renderAlertFeed();
    renderHardwareTab();
    renderFleetTab();
  }
}

function updateHeaderStats(data) {
  const hdrActiveFleet = document.getElementById("hdrActiveFleet");
  const hdrCriticalCount = document.getElementById("hdrCriticalCount");
  const hdrSiteCount = document.getElementById("hdrSiteCount");
  
  const kpiTotalBins = document.getElementById("kpiTotalBins");
  const kpiAvgFill = document.getElementById("kpiAvgFill");
  const kpiCriticalBins = document.getElementById("kpiCriticalBins");
  const kpiSitesReporting = document.getElementById("kpiSitesReporting");
  const fills = Object.values(cityState.readings).flatMap(siteReadings =>
    Object.values(siteReadings || {}).map(getFillValue).filter(value => value !== null)
  );
  const criticalCount = fills.filter(fill => fill >= cityState.threshold).length;
  const sitesReporting = Object.values(cityState.readings).filter(siteReadings =>
    Object.values(siteReadings || {}).some(reading => getFillValue(reading) !== null)
  ).length;
  const fleet = Array.isArray(data.fleet) ? data.fleet : [];
  const activeFleetCount = fleet.filter(vehicle =>
    ["EN_ROUTE", "COLLECTING", "ON_PATROL"].includes(vehicle.status)
  ).length;
  const averageFill = fills.length
    ? (fills.reduce((total, fill) => total + fill, 0) / fills.length).toFixed(1)
    : null;

  if (hdrSiteCount) hdrSiteCount.textContent = Object.keys(cityState.sitesDirectory).length || "—";
  if (hdrActiveFleet) hdrActiveFleet.textContent = fleet.length ? `${activeFleetCount} / ${fleet.length}` : "—";
  if (hdrCriticalCount) hdrCriticalCount.textContent = fills.length ? String(criticalCount) : "—";
  if (kpiTotalBins) kpiTotalBins.textContent = fills.length ? `${fills.length} bins` : "—";
  if (kpiAvgFill) kpiAvgFill.textContent = averageFill === null ? "—" : `${averageFill}%`;
  if (kpiCriticalBins) kpiCriticalBins.textContent = fills.length ? String(criticalCount) : "—";
  if (kpiSitesReporting) kpiSitesReporting.textContent = String(sitesReporting);

  const siteCount = document.getElementById("mapSiteCount");
  if (siteCount) siteCount.textContent = `${Object.keys(cityState.sitesDirectory).length} sites`;
  const alertBadge = document.getElementById("hdrAlertBadge");
  if (alertBadge) alertBadge.classList.toggle("has-alerts", criticalCount > 0);
}

// ---------------------------------------------------------------------------
// LEAFLET GIS CITY MAP (TUMAKURU: 13.3392° N, 77.1018° E)
// ---------------------------------------------------------------------------
function initGisMap() {
  const mapElement = document.getElementById("cityGisMap");
  if (!mapElement || cityState.map) return;

  // Center specifically on Tumakuru Town Center & B.H. Road Corridor
  cityState.map = L.map('cityGisMap', {
    zoomControl: true,
    attributionControl: false
  }).setView([13.3392, 77.1018], 13);

  // Set default Esri Dark Gray Canvas (Clean, Dark, Zero Watermarks)
  switchBasemap("esri_dark");
  renderMapMarkers();

  // Resize and orientation listener for seamless mobile responsiveness
  window.addEventListener('resize', () => {
    if (cityState.map) {
      setTimeout(() => cityState.map.invalidateSize(), 150);
    }
  });
  window.addEventListener('orientationchange', () => {
    if (cityState.map) {
      setTimeout(() => cityState.map.invalidateSize(), 250);
    }
  });
}

function switchBasemap(styleKey) {
  if (!cityState.map) return;

  if (cityState.currentTileLayer) {
    cityState.map.removeLayer(cityState.currentTileLayer);
  }
  if (cityState.currentTileLabelLayer) {
    cityState.map.removeLayer(cityState.currentTileLabelLayer);
    cityState.currentTileLabelLayer = null;
  }

  if (styleKey === "esri_dark") {
    // Esri World Dark Gray Canvas Base
    cityState.currentTileLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 16
    }).addTo(cityState.map);

    // Reference Labels
    cityState.currentTileLabelLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 16
    }).addTo(cityState.map);

  } else if (styleKey === "osm_standard") {
    cityState.currentTileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19
    }).addTo(cityState.map);

  } else if (styleKey === "esri_satellite") {
    cityState.currentTileLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
      maxZoom: 18
    }).addTo(cityState.map);
  }
}

function renderMapMarkers() {
  if (!cityState.map) return;

  // Clear existing site markers
  Object.values(cityState.markers).forEach(m => cityState.map.removeLayer(m));
  cityState.markers = {};

  // Render Tumakuru Smart Bin Hubs
  Object.keys(cityState.sitesDirectory).forEach(siteId => {
    const site = cityState.sitesDirectory[siteId];
    const r = cityState.readings[siteId] || {};
    const orgFill = getFillValue(r.organic);
    const dryFill = getFillValue(r.dry);
    const availableFills = [orgFill, dryFill].filter(value => value !== null);
    const maxFill = availableFills.length ? Math.max(...availableFills) : null;

    let markerClass = "marker-unknown";
    if (maxFill !== null && maxFill < 60) markerClass = "marker-normal";
    if (maxFill >= cityState.threshold) markerClass = "marker-critical";
    else if (maxFill >= 60) markerClass = "marker-warning";

    const customIcon = L.divIcon({
      className: 'custom-bin-div-icon',
      html: `<div class="leaflet-bin-marker ${markerClass}">${maxFill === null ? "—" : `${maxFill}%`}</div>`,
      iconSize: [34, 34],
      iconAnchor: [17, 17]
    });

    const marker = L.marker([site.lat, site.lng], { icon: customIcon }).addTo(cityState.map);

    const orgLabel = orgFill === null ? "—" : `${orgFill}%`;
    const dryLabel = dryFill === null ? "—" : `${dryFill}%`;
    const popupHtml = `
      <div style="padding: 6px 4px; min-width: 230px;">
        <div style="font-size: 0.72rem; color: #94a3b8; text-transform: uppercase; font-weight: bold;">${site.ward}</div>
        <h4 style="margin: 3px 0 2px 0; font-size: 0.95rem; font-weight: 800; color: #fff;">${site.name}</h4>
        <div style="font-size: 0.75rem; color: #fbbf24; margin-bottom: 8px;">${site.kannada_name || ''}</div>
        <p style="font-size: 0.72rem; color: #94a3b8;">Prototype reading; physical sensor status is unverified.</p>
        
        <div style="display: flex; gap: 8px; margin-bottom: 10px;">
          <div style="flex: 1; background: rgba(16,185,129,0.15); padding: 5px 8px; border-radius: 6px; border: 1px solid rgba(16,185,129,0.3);">
            <div style="font-size: 0.65rem; color: #6ee7b7;">ORGANIC</div>
            <div style="font-size: 1.1rem; font-weight: 800; color: #fff;">${orgLabel}</div>
          </div>
          <div style="flex: 1; background: rgba(6,182,212,0.15); padding: 5px 8px; border-radius: 6px; border: 1px solid rgba(6,182,212,0.3);">
            <div style="font-size: 0.65rem; color: #67e8f9;">DRY WASTE</div>
            <div style="font-size: 1.1rem; font-weight: 800; color: #fff;">${dryLabel}</div>
          </div>
        </div>

        <button onclick="dispatchTruckToSite('${siteId}')" style="width: 100%; padding: 6px; background: linear-gradient(135deg, #2563eb, #3b82f6); border: none; border-radius: 6px; color: #fff; font-weight: bold; font-size: 0.78rem; cursor: pointer; margin-bottom: 5px;">
          🚛 Dispatch prototype vehicle
        </button>
        <button onclick="inspectSiteInHardware('${siteId}')" style="width: 100%; padding: 5px; background: rgba(255,255,255,0.08); border: 1px solid rgba(255,255,255,0.15); border-radius: 6px; color: #cbd5e1; font-size: 0.72rem; cursor: pointer;">
          🛰️ Deep Inspect Sensors
        </button>
      </div>
    `;

    marker.bindPopup(popupHtml);
    cityState.markers[siteId] = marker;
  });

  // Render Tumakuru Sanitation Fleets
  Object.values(cityState.truckMarkers).forEach(m => cityState.map.removeLayer(m));
  cityState.truckMarkers = {};

  cityState.fleet.forEach(truck => {
    const truckIcon = L.divIcon({
      className: 'custom-truck-div-icon',
      html: `<div class="leaflet-truck-marker">🚛 ${truck.id}</div>`,
      iconSize: [110, 28],
      iconAnchor: [55, 14]
    });

    const tMarker = L.marker([truck.lat, truck.lng], { icon: truckIcon }).addTo(cityState.map);
    tMarker.bindPopup(`
      <div style="padding: 4px;">
        <h4 style="color: #60a5fa; font-size: 0.9rem; margin-bottom: 4px;">${truck.id} &bull; ${truck.vehicle_num}</h4>
        <p style="font-size: 0.75rem; color: #ccc; margin: 0 0 4px 0;"><strong>Modelled target:</strong> ${truck.current_target || "None"}</p>
        <p style="font-size: 0.75rem; color: #94a3b8; margin: 0;">Prototype position; live GPS is not connected.</p>
      </div>
    `);
    cityState.truckMarkers[truck.id] = tMarker;
  });
}

function renderMapSidebar() {
  const container = document.getElementById("mapSiteDirectoryList");
  if (!container) return;
  container.innerHTML = "";

  const siteIds = Object.keys(cityState.sitesDirectory);
  if (!siteIds.length) {
    container.innerHTML = '<p class="empty-state">No site readings are available.</p>';
    return;
  }

  siteIds.forEach(siteId => {
    const site = cityState.sitesDirectory[siteId];
    const r = cityState.readings[siteId] || {};
    const orgFill = getFillValue(r.organic);
    const dryFill = getFillValue(r.dry);
    const availableFills = [orgFill, dryFill].filter(value => value !== null);
    const maxFill = availableFills.length ? Math.max(...availableFills) : null;
    const maxLabel = maxFill === null ? "No reading" : `${maxFill}%`;
    const statusClass = maxFill === null
      ? "unknown"
      : (maxFill >= cityState.threshold ? "fail" : (maxFill >= 60 ? "warning" : "pass"));
    const orgLabel = orgFill === null ? "No reading" : `${orgFill}%`;
    const dryLabel = dryFill === null ? "No reading" : `${dryFill}%`;

    const card = document.createElement("div");
    card.className = `site-item-card ${maxFill >= cityState.threshold ? 'active' : ''}`;
    card.setAttribute("role", "button");
    card.tabIndex = 0;
    card.setAttribute("aria-label", `Locate ${site.name} on the map`);
    card.innerHTML = `
      <div class="site-item-header">
        <div>
          <div class="site-name-title">${site.name}</div>
          <div class="site-ward-tag">${site.ward} &bull; <span style="color: #fde68a;">${site.kannada_name || ''}</span></div>
        </div>
        <span class="status-tag ${statusClass}" style="font-size: 0.7rem;">${maxLabel}</span>
      </div>
      <div class="mini-fill-bars">
        <div class="mini-bar-wrap">
          <div class="mini-bar-label"><span>Organic</span><span>${orgLabel}</span></div>
          <div class="mini-bar-track">
            <div class="mini-bar-fill" style="width: ${orgFill ?? 0}%; background: #10b981;"></div>
          </div>
        </div>
        <div class="mini-bar-wrap">
          <div class="mini-bar-label"><span>Dry</span><span>${dryLabel}</span></div>
          <div class="mini-bar-track">
            <div class="mini-bar-fill" style="width: ${dryFill ?? 0}%; background: #06b6d4;"></div>
          </div>
        </div>
      </div>
    `;

    const locateSite = () => {
      if (cityState.map && cityState.markers[siteId]) {
        cityState.map.flyTo([site.lat, site.lng], 15, { duration: 1.2 });
        cityState.markers[siteId].openPopup();
      }
    };
    card.addEventListener("click", locateSite);
    card.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        locateSite();
      }
    });

    container.appendChild(card);
  });
}

// Global actions exposed to popup buttons
window.dispatchTruckToSite = async function(siteId) {
  try {
    const availableTruck = cityState.fleet.find(t =>
      ["IDLE", "AVAILABLE", "RETURNING", "ON_PATROL"].includes(t.status)
    );
    if (!availableTruck) {
      alert("No prototype vehicles are currently available for dispatch.");
      return false;
    }
    const res = await fetchJson("/api/fleet/dispatch", {
      method: "POST",
      headers: authHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        truck_id: availableTruck.id,
        target_site_id: siteId
      })
    });
    alert(`Prototype dispatch accepted.\n${availableTruck.id} assigned to ${cityState.sitesDirectory[siteId]?.name || siteId}.\nEstimated arrival: ${res.eta_minutes ?? "—"} minutes.`);
    await fetchCityOverview();
    return true;
  } catch (e) {
    console.error("Dispatch error:", e);
    alert(`Dispatch failed: ${e.message}`);
    return false;
  }
};

window.inspectSiteInHardware = function(siteId) {
  cityState.currentInspectedSite = siteId;
  const hwTabBtn = document.querySelector('[data-tab="tab-hardware"]');
  if (hwTabBtn) hwTabBtn.click();

  const select = document.getElementById("hardwareSiteSelect");
  if (select) select.value = siteId;
  renderHardwareTab();
};

window.dispatchZonalFleet = function(zoneKey) {
  const criticalSiteInZone = Object.keys(cityState.sitesDirectory).find(id => {
    if (cityState.sitesDirectory[id].zone !== zoneKey) return false;
    const readings = cityState.readings[id] || {};
    return [getFillValue(readings.organic), getFillValue(readings.dry)]
      .some(fill => fill !== null && fill >= cityState.threshold);
  });
  if (criticalSiteInZone) {
    window.dispatchTruckToSite(criticalSiteInZone);
  } else {
    alert("No critical site is present in this prototype zone's current readings.");
  }
};

async function optimizeFleetRoutes() {
  const criticalSites = Object.keys(cityState.sitesDirectory).filter(id => {
    const r = cityState.readings[id] || {};
    return [getFillValue(r.organic), getFillValue(r.dry)]
      .some(fill => fill !== null && fill >= cityState.threshold);
  });

  if (criticalSites.length === 0) {
    alert("No critical sites are present in the currently loaded prototype readings.");
    return;
  }

  for (const siteId of criticalSites) {
    if (!await window.dispatchTruckToSite(siteId)) break;
  }
}

// ---------------------------------------------------------------------------
// REAL-TIME ALERTS FEED
// ---------------------------------------------------------------------------
function renderAlertFeed() {
  const container = document.getElementById("cityAlertStream");
  if (!container) return;
  container.innerHTML = "";

  if (cityState.alerts.length === 0) {
    container.innerHTML = `
      <p class="empty-state">No alert records are available.</p>
    `;
    return;
  }

  cityState.alerts.slice(0, 8).forEach(alert => {
    const isAck = alert.status === "ACKNOWLEDGED";
    const alertTime = new Date(alert.timestamp);
    const timeLabel = Number.isNaN(alertTime.getTime()) ? "Time unavailable" : alertTime.toLocaleTimeString();
    const row = document.createElement("div");
    row.className = `alert-row ${isAck ? 'acknowledged' : ''}`;
    row.innerHTML = `
      <div>
        <div style="display: flex; align-items: center; gap: 0.6rem; margin-bottom: 0.2rem;">
          <span style="font-weight: 800; color: ${isAck ? '#fff' : '#fca5a5'}; font-size: 0.95rem;">${escapeHtml(alert.subject || 'Threshold breach')}</span>
          <span style="font-size: 0.7rem; font-family: var(--font-mono); color: var(--text-muted);">${escapeHtml(timeLabel)}</span>
        </div>
        <p style="font-size: 0.82rem; color: var(--text-secondary); margin: 0 0 0.4rem 0;">${escapeHtml(alert.message || "")}</p>
        <div style="display: flex; gap: 0.5rem; font-size: 0.72rem; color: var(--text-muted);">
          <span>📍 ${escapeHtml(alert.site_name || alert.site_id || "Site not reported")}</span>
          <span>&bull;</span>
          <span>📦 ${escapeHtml(alert.bin_type?.toUpperCase() || "Bin not reported")} (${Number.isFinite(alert.fill_percent) ? `${alert.fill_percent}%` : "—"})</span>
        </div>
      </div>
      <div>
        ${isAck ? `
          <span style="font-size: 0.8rem; color: var(--text-muted); font-weight: 700;">✓ Acknowledged</span>
        ` : `
          <button class="btn btn-primary" onclick="window.dispatchTruckToSite('${alert.site_id}')" style="padding: 0.45rem 0.9rem; font-size: 0.8rem;">
            🚛 Dispatch TMP Truck
          </button>
        `}
      </div>
    `;
    container.appendChild(row);
  });
}

// ---------------------------------------------------------------------------
// DUAL-BIN HARDWARE TAB RENDERER
// ---------------------------------------------------------------------------
function renderHardwareTab() {
  const siteId = cityState.currentInspectedSite;
  const site = cityState.sitesDirectory[siteId];
  const readings = cityState.readings[siteId] || {};

  // Update Metadata Banner
  const hwHubName = document.getElementById("hwHubName");
  const hwWardName = document.getElementById("hwWardName");
  const hwAddress = document.getElementById("hwAddress");
  const hwBatteryMv = document.getElementById("hwBatteryMv");
  const hwTempC = document.getElementById("hwTempC");
  const hwOdor = document.getElementById("hwOdor");

  if (hwHubName) hwHubName.textContent = site?.name || "Site data unavailable";
  if (hwWardName) hwWardName.textContent = site ? `${site.ward || "Ward not reported"} • ${site.zone || "Zone not reported"}` : "No site data";
  if (hwAddress) hwAddress.textContent = site?.address || "Address not provided by the API";
  if (hwBatteryMv) hwBatteryMv.textContent = site?.battery_mv == null ? "Not reported" : `${site.battery_mv} mV`;
  if (hwTempC) hwTempC.textContent = site?.temperature_c == null ? "Not reported" : `${site.temperature_c} °C`;
  if (hwOdor) hwOdor.textContent = site?.odor_index || "Not reported";

  renderBinCard("organic", readings.organic);
  renderBinCard("dry", readings.dry);
}

function renderBinCard(binType, reading) {
  const suffix = binType === "organic" ? "Org" : "Dry";
  const fill = getFillValue(reading);
  const distance = typeof reading?.distance_cm === "number" && Number.isFinite(reading.distance_cm)
    ? reading.distance_cm
    : null;
  const critical = fill !== null && fill >= cityState.threshold;
  const visual = document.getElementById(`hwVisual${suffix}`);
  const fillText = document.getElementById(`hwTxtFill${suffix}`);
  const distanceText = document.getElementById(`hwTxtDist${suffix}`);
  const pill = document.getElementById(`hwPill${suffix}`);
  const card = document.getElementById(`hwCard${suffix}`);
  const slider = document.getElementById(`hwSlider${suffix}`);
  const sliderValue = document.getElementById(`hwSliderVal${suffix}`);

  if (visual) {
    visual.style.height = `${fill ?? 0}%`;
    visual.classList.toggle("critical", critical);
  }
  if (fillText) fillText.innerHTML = fill === null
    ? "—"
    : `<span>${fill}</span><span class="metric-unit">%</span>`;
  if (distanceText) distanceText.innerHTML = distance === null
    ? "—"
    : `<span>${distance.toFixed(1)}</span><span class="metric-unit">cm</span>`;
  if (pill) {
    pill.className = `bin-state-pill ${fill === null ? "unknown" : (critical ? "critical" : "normal")}`;
    pill.textContent = fill === null ? "NO READING" : (critical ? "AT THRESHOLD" : "BELOW THRESHOLD");
  }
  if (card) card.classList.toggle("critical", critical);
  if (slider) slider.value = String(fill ?? 0);
  if (sliderValue) sliderValue.textContent = `${slider?.value || 0}%`;
}

// ---------------------------------------------------------------------------
// SANITATION FLEET TAB RENDERER
// ---------------------------------------------------------------------------
function renderFleetTab() {
  const container = document.getElementById("fleetGridList");
  if (!container) return;
  container.innerHTML = "";

  if (!cityState.fleet.length) {
    container.innerHTML = '<p class="empty-state">No fleet entries are available from the API.</p>';
    return;
  }

  cityState.fleet.forEach(truck => {
    const card = document.createElement("div");
    card.className = "glass-panel truck-card";
    card.innerHTML = `
      <div class="truck-card-header">
        <div>
          <span class="site-ward-tag">${truck.zone} &bull; ${truck.type}</span>
          <div class="truck-id-badge">🚛 ${truck.id} &bull; ${truck.vehicle_num}</div>
        </div>
        <span class="truck-status-pill status-tag ${truck.status === 'EN_ROUTE' ? 'warning' : (truck.status === 'COLLECTING' ? 'fail' : 'pass')}">
          ${truck.status}
        </span>
      </div>

      <div class="truck-metrics-row">
        <div class="truck-metric-box">
          <div class="truck-metric-val">${truck.capacity_filled_pct ?? "—"}%</div>
          <div class="truck-metric-lbl">Model capacity</div>
        </div>
        <div class="truck-metric-box">
          <div class="truck-metric-val" style="color: #34d399;">${truck.battery_pct ?? "—"}%</div>
          <div class="truck-metric-lbl">Model battery</div>
        </div>
        <div class="truck-metric-box">
          <div class="truck-metric-val" style="color: #38bdf8;">${truck.speed_kmh ?? "—"} km/h</div>
          <div class="truck-metric-lbl">Reported speed</div>
        </div>
      </div>

      <div style="background: rgba(255,255,255,0.03); padding: 0.85rem; border-radius: 8px; border: 1px solid var(--border-subtle); font-size: 0.82rem;">
        <div><strong>Assigned target:</strong> ${truck.current_target || "None"}</div>
        <div style="margin-top: 0.3rem;"><strong>Operator:</strong> ${truck.driver || "Not reported"}</div>
      </div>

      <div style="display: flex; gap: 0.75rem;">
        <button class="btn btn-primary" onclick="dispatchZonalFleet('${truck.zone}')" style="flex: 1;">
          ⚡ Dispatch Next Critical Site
        </button>
      </div>
    `;
    container.appendChild(card);
  });
}

// ---------------------------------------------------------------------------
// CHART.JS EXECUTIVE ANALYTICS
// ---------------------------------------------------------------------------
function initAnalyticsCharts() {
  const hourlyCanvas = document.getElementById("chartHourlyCurve");

  if (hourlyCanvas && !cityState.hourlyChart) {
    const ctx = hourlyCanvas.getContext("2d");
    cityState.hourlyChart = new Chart(ctx, {
      type: "line",
      data: {
        labels: [],
        datasets: [
          {
            label: "Organic (generated tons)",
            data: [],
            borderColor: "#10b981",
            backgroundColor: "rgba(16, 185, 129, 0.15)",
            fill: true,
            tension: 0.4
          },
          {
            label: "Dry waste (generated tons)",
            data: [],
            borderColor: "#06b6d4",
            backgroundColor: "rgba(6, 182, 212, 0.15)",
            fill: true,
            tension: 0.4
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: "#cbd5e1" } }
        },
        scales: {
          x: { ticks: { color: "#64748b" }, grid: { color: "rgba(255,255,255,0.05)" } },
          y: { ticks: { color: "#64748b" }, grid: { color: "rgba(255,255,255,0.05)" } }
        }
      }
    });
  }

  loadHourlyAnalyticsData();
}

async function loadHourlyAnalyticsData() {
  const status = document.getElementById("hourlyChartStatus");
  if (status) status.textContent = "Loading generated prototype series…";
  try {
    const data = await fetchJson("/api/analytics/hourly-trends");
    const labels = Array.isArray(data.labels) ? data.labels : [];
    const organic = Array.isArray(data.organic_tons) ? data.organic_tons : [];
    const dry = Array.isArray(data.dry_tons) ? data.dry_tons : [];
    if (cityState.hourlyChart) {
      cityState.hourlyChart.data.labels = labels;
      cityState.hourlyChart.data.datasets[0].data = organic;
      cityState.hourlyChart.data.datasets[1].data = dry;
      cityState.hourlyChart.update();
    }
    if (status) {
      status.textContent = labels.length
        ? "Generated prototype series; not measured waste tonnage."
        : "No hourly series is available.";
    }
  } catch (e) {
    console.error("Hourly analytics error:", e);
    if (status) status.textContent = "Could not load the generated prototype series.";
  }
}

// ---------------------------------------------------------------------------
// WEBSOCKET TELEMETRY STREAM
// ---------------------------------------------------------------------------
function initWebSocket() {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${protocol}//${window.location.host}/ws`;

  if (!cityState.overviewInterval) {
    cityState.overviewInterval = window.setInterval(fetchCityOverview, 3500);
  }

  try {
    const ws = new WebSocket(wsUrl);

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data);
        if (msg.type === "INITIAL_STATE") {
          cityState.sitesDirectory = msg.sites_directory || cityState.sitesDirectory;
          cityState.readings = msg.readings || cityState.readings;
          cityState.fleet = msg.fleet || cityState.fleet;
          cityState.alerts = msg.alerts || cityState.alerts;
          if (Number.isFinite(msg.threshold)) cityState.threshold = msg.threshold;
          updateHeaderStats({ fleet: cityState.fleet });
          renderMapMarkers();
          renderMapSidebar();
          renderAlertFeed();
          renderHardwareTab();
          renderFleetTab();
        } else if (msg.type === "TELEMETRY_UPDATE") {
          if (!cityState.readings[msg.site_id]) cityState.readings[msg.site_id] = {};
          cityState.readings[msg.site_id][msg.bin_type] = msg.reading;
          updateHeaderStats({ fleet: cityState.fleet });
          renderMapMarkers();
          renderMapSidebar();
          if (msg.site_id === cityState.currentInspectedSite) renderHardwareTab();
        } else if (msg.type === "NEW_ALERT") {
          cityState.alerts.unshift(msg.alert);
          sfx.playBreachAlert();
          renderAlertFeed();
          renderMapMarkers();
        } else if (msg.type === "TRUCK_DISPATCHED") {
          const found = cityState.fleet.find(t => t.id === msg.truck.id);
          if (found) Object.assign(found, msg.truck);
          updateHeaderStats({ fleet: cityState.fleet });
          renderFleetTab();
          renderMapMarkers();
        } else if (msg.type === "CITY_SURGE_EVENT") {
          sfx.playBreachAlert();
          fetchCityOverview();
        }
      } catch (e) {
        console.error("WS parse error:", e);
      }
    };

    ws.onclose = () => {
      setDataStatus("Realtime stream disconnected; API refresh will continue while it reconnects.", "loading");
      setTimeout(initWebSocket, 4000);
    };
  } catch (err) {
    console.warn("WebSocket fallback active:", err);
  }
}
