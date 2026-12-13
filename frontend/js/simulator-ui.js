/**
 * City Municipal Corporation & Commission Command Center
 * Hardware Tab Interactive Injector & Simulator Controls
 */

document.addEventListener("DOMContentLoaded", () => {
  const sliderOrg = document.getElementById("hwSliderOrg");
  const sliderDry = document.getElementById("hwSliderDry");
  const btnAddOrg = document.getElementById("hwBtnAddOrg");
  const btnAddDry = document.getElementById("hwBtnAddDry");
  const btnEmptyOrg = document.getElementById("hwBtnEmptyOrg");
  const btnEmptyDry = document.getElementById("hwBtnEmptyDry");
  const btnEmptyHub = document.getElementById("btnEmptyInspectedHub");

  function showFeedback(message, state) {
    const feedback = document.getElementById("simulatorFeedback");
    if (!feedback) return;
    feedback.textContent = message;
    feedback.dataset.state = state;
  }

  function refreshReadings(siteId, binType, reading) {
    cityState.readings[siteId] = cityState.readings[siteId] || {};
    cityState.readings[siteId][binType] = reading;
    updateHeaderStats({ fleet: cityState.fleet });
    if (cityState.map) renderMapMarkers();
    renderMapSidebar();
    renderHardwareTab();
  }

  async function sendSimulationRequest(url, body) {
    const response = await fetch(url, {
      method: "POST",
      headers: authHeaders(body ? { "Content-Type": "application/json" } : {}),
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(data?.detail || `Request failed (${response.status}).`);
    }
    return data;
  }

  async function pushHubReading(binType, fillVal) {
    const siteId = cityState.currentInspectedSite || "SITE_TUM_001";
    try {
      const reading = await sendSimulationRequest("/api/simulator/update", {
        site_id: siteId,
        bin_type: binType,
        fill_percent: Number.parseInt(fillVal, 10),
        noise_cm: 0.0
      });
      refreshReadings(siteId, binType, reading);
      showFeedback("Prototype reading updated.", "success");
      return true;
    } catch (e) {
      showFeedback(`Could not update the prototype reading: ${e.message}`, "error");
      return false;
    }
  }

  async function emptyHubBin(binType) {
    const siteId = cityState.currentInspectedSite || "SITE_TUM_001";
    try {
      const query = new URLSearchParams({ site_id: siteId, bin_type: binType });
      const reading = await sendSimulationRequest(`/api/simulator/empty-bin?${query}`);
      refreshReadings(siteId, binType, reading);
      showFeedback(`Prototype ${binType} bin reading reset.`, "success");
      return true;
    } catch (e) {
      showFeedback(`Could not reset the prototype reading: ${e.message}`, "error");
      return false;
    }
  }

  if (sliderOrg) {
    sliderOrg.addEventListener("input", (e) => {
      const valEl = document.getElementById("hwSliderValOrg");
      if (valEl) valEl.textContent = `${e.target.value}%`;
    });
    sliderOrg.addEventListener("change", (e) => {
      pushHubReading("organic", e.target.value);
    });
  }

  if (sliderDry) {
    sliderDry.addEventListener("input", (e) => {
      const valEl = document.getElementById("hwSliderValDry");
      if (valEl) valEl.textContent = `${e.target.value}%`;
    });
    sliderDry.addEventListener("change", (e) => {
      pushHubReading("dry", e.target.value);
    });
  }

  if (btnAddOrg) {
    btnAddOrg.addEventListener("click", () => {
      const siteId = cityState.currentInspectedSite || "SITE_TUM_001";
      const current = getFillValue(cityState.readings[siteId]?.organic) ?? 0;
      pushHubReading("organic", Math.min(100, current + 15));
    });
  }

  if (btnAddDry) {
    btnAddDry.addEventListener("click", () => {
      const siteId = cityState.currentInspectedSite || "SITE_TUM_001";
      const current = getFillValue(cityState.readings[siteId]?.dry) ?? 0;
      pushHubReading("dry", Math.min(100, current + 15));
    });
  }

  if (btnEmptyOrg) {
    btnEmptyOrg.addEventListener("click", () => {
      emptyHubBin("organic");
    });
  }

  if (btnEmptyDry) {
    btnEmptyDry.addEventListener("click", () => {
      emptyHubBin("dry");
    });
  }

  if (btnEmptyHub) {
    btnEmptyHub.addEventListener("click", async () => {
      const organicReset = await emptyHubBin("organic");
      const dryReset = await emptyHubBin("dry");
      if (organicReset && dryReset) showFeedback("Both prototype bin readings were reset.", "success");
      else showFeedback("One or more prototype bin readings could not be reset.", "error");
    });
  }
});
