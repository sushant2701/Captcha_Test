const serverEl = document.getElementById("serverStatus");
const activeEl = document.getElementById("activeStatus");
const toggleBtn = document.getElementById("toggleBtn");

async function checkServer() {
  try {
    const res = await fetch("http://127.0.0.1:8765/health", { method: "GET" });
    if (res.ok || res.status === 404) {
      serverEl.textContent = "Online";
      serverEl.className = "badge ok";
      return;
    }
  } catch (_) {}
  serverEl.textContent = "Offline";
  serverEl.className = "badge off";
}

function renderActive(enabled) {
  activeEl.textContent = enabled ? "Active" : "Paused";
  activeEl.className = enabled ? "badge ok" : "badge off";
  toggleBtn.textContent = enabled ? "Disable Auto-Solve" : "Enable Auto-Solve";
}

chrome.storage.local.get({ autoSolveEnabled: true }, (data) => {
  renderActive(Boolean(data.autoSolveEnabled));
});

toggleBtn.addEventListener("click", () => {
  chrome.storage.local.get({ autoSolveEnabled: true }, (data) => {
    const next = !Boolean(data.autoSolveEnabled);
    chrome.storage.local.set({ autoSolveEnabled: next }, () => renderActive(next));
  });
});

checkServer();