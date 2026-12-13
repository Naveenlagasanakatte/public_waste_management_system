/**
 * Smart Waste Management System (SWMS-2026-P1)
 * QA Validation Suite & CSV Audit Log Controller
 */

document.addEventListener("DOMContentLoaded", () => {
  const btnRunQA = document.getElementById("btnRunAllQATests");
  const qaTableBody = document.getElementById("qaResultsTableBody");
  const btnRefreshCSV = document.getElementById("btnRefreshCSV");
  const btnDownloadCSV = document.getElementById("btnDownloadCSV");
  const csvTableBody = document.getElementById("csvTableBody");
  const csvStatus = document.getElementById("csvStatus");

  function showTableMessage(tableBody, columnCount, message) {
    if (!tableBody) return;
    const row = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = columnCount;
    cell.className = "empty-state-cell";
    cell.textContent = message;
    row.appendChild(cell);
    tableBody.replaceChildren(row);
  }

  // Run QA Validation Tests
  if (btnRunQA) {
    btnRunQA.addEventListener("click", async () => {
      btnRunQA.disabled = true;
      btnRunQA.innerHTML = `<span>⏳</span> Running 10 Acceptance Tests...`;
      qaTableBody.innerHTML = `
        <tr>
          <td colspan="6" style="text-align: center; color: var(--color-dry); padding: 2rem;">
            Executing sensor physics tests, state machine de-duplication, reset validation, and schema checks...
          </td>
        </tr>
      `;

      try {
        const data = await fetchJson("/api/qa/run-tests", {
          method: "POST",
          headers: authHeaders()
        });
        if (!Array.isArray(data.results)) {
          throw new Error("The QA endpoint returned an invalid response.");
        }

        qaTableBody.innerHTML = "";
        data.results.forEach(test => {
          const row = document.createElement("tr");
          row.innerHTML = `
            <td style="font-weight: 700; color: var(--text-muted);">${test.id}</td>
            <td style="font-weight: 600; color: var(--text-primary);">${test.name}</td>
            <td style="color: var(--text-secondary); font-size: 0.82rem;">${test.description}</td>
            <td style="font-family: var(--font-mono); font-size: 0.78rem; color: #93c5fd;">${test.criteria}</td>
            <td style="font-family: var(--font-mono); font-size: 0.8rem; color: ${test.passed ? '#34d399' : '#f87171'};">${test.measured}</td>
            <td>
              <span class="status-tag ${test.passed ? 'pass' : 'fail'}">
                ${test.passed ? '✓ PASSED' : '✗ FAILED'}
              </span>
            </td>
          `;
          qaTableBody.appendChild(row);
        });

        console.log(`[QA] Executed ${data.total_tests} prototype checks. Pass rate: ${data.pass_rate} (${data.passed_tests}/${data.total_tests})`);
      } catch (err) {
        showTableMessage(qaTableBody, 6, `Could not run prototype checks: ${err.message}`);
      } finally {
        btnRunQA.disabled = false;
        btnRunQA.innerHTML = `<span>▶️</span> Run All 10 Validation Tests`;
      }
    });
  }

  // Load and Render CSV Logs
  window.loadCSVLogs = async function() {
    if (!csvTableBody) return;
    if (csvStatus) csvStatus.textContent = "Loading prototype log entries…";
    try {
      const response = await fetch("/api/logs/csv", { headers: authHeaders() });
      if (!response.ok) {
        const error = await response.json().catch(() => null);
        throw new Error(error?.detail || `Request failed (${response.status}).`);
      }
      const text = await response.text();
      const lines = text.trim() ? text.trim().split(/\r?\n/) : [];

      csvTableBody.innerHTML = "";
      if (lines.length <= 1) {
        showTableMessage(csvTableBody, 5, "No prototype log entries are available.");
        if (csvStatus) csvStatus.textContent = "Log request completed.";
        return;
      }

      // Skip header line
      for (let i = lines.length - 1; i >= 1; i--) {
        const parts = lines[i].split(",").map(value => value.trim());
        if (parts.length >= 5) {
          const row = document.createElement("tr");
          parts.slice(0, 4).forEach(value => {
            const cell = document.createElement("td");
            cell.textContent = value;
            row.appendChild(cell);
          });
          const actionCell = document.createElement("td");
          const actionTag = document.createElement("span");
          actionTag.className = `status-tag ${parts[4].includes("DISPATCHED") ? "fail" : "pass"}`;
          actionTag.textContent = parts[4];
          actionCell.appendChild(actionTag);
          row.appendChild(actionCell);
          csvTableBody.appendChild(row);
        }
      }
      if (csvStatus) csvStatus.textContent = "Prototype log entries loaded.";
    } catch (e) {
      if (csvStatus) csvStatus.textContent = `Could not load the log: ${e.message}`;
      showTableMessage(csvTableBody, 5, "Log entries could not be loaded.");
    }
  };

  if (btnRefreshCSV) {
    btnRefreshCSV.addEventListener("click", () => {
      window.loadCSVLogs();
      console.log("[AUDIT] Refreshed CSV audit logs.");
    });
  }

  if (btnDownloadCSV) {
    btnDownloadCSV.addEventListener("click", async event => {
      event.preventDefault();
      try {
        const response = await fetch(btnDownloadCSV.href, { headers: authHeaders() });
        if (!response.ok) {
          const error = await response.json().catch(() => null);
          throw new Error(error?.detail || `Request failed (${response.status}).`);
        }
        const url = URL.createObjectURL(await response.blob());
        const download = document.createElement("a");
        download.href = url;
        download.download = "swms-prototype-alert-log.csv";
        document.body.appendChild(download);
        download.click();
        download.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (csvStatus) csvStatus.textContent = "Prototype CSV download started.";
      } catch (error) {
        if (csvStatus) csvStatus.textContent = `Could not download the log: ${error.message}`;
      }
    });
  }
});
