let runtimeConfig = {
    serverUrl: "http://127.0.0.1:8765",
    apiKey: "vlm-local-secret-key",
    autoSubmit: true
};

fetch(chrome.runtime.getURL("runtime_config.json"))
    .then((r) => r.json())
    .then((cfg) => {
        runtimeConfig = { ...runtimeConfig, ...cfg };
    })
    .catch(() => { });

const attachedTabs = new Set();

chrome.debugger.onDetach.addListener((source) => {
    if (source?.tabId) attachedTabs.delete(source.tabId);
});

async function ensureDebugger(tabId) {
    if (attachedTabs.has(tabId)) return;
    await chrome.debugger.attach({ tabId }, "1.3");
    attachedTabs.add(tabId);
}

async function dispatchTrustedCdpClick(tabId, x, y) {
    await ensureDebugger(tabId);
    const startX = Math.max(4, Math.round(x - 65));
    const startY = Math.max(4, Math.round(y + 28));
    const steps = 8;

    for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const ease = t * t * (3 - 2 * t);
        const mx = Math.round(startX + (x - startX) * ease);
        const my = Math.round(startY + (y - startY) * ease + Math.sin(t * Math.PI) * 6);
        await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
            type: "mouseMoved",
            x: mx,
            y: my,
            button: "none"
        });
        await new Promise((r) => setTimeout(r, 12));
    }

    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
        type: "mousePressed",
        x: Math.round(x),
        y: Math.round(y),
        button: "left",
        clickCount: 1
    });
    await new Promise((r) => setTimeout(r, 95));
    await chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", {
        type: "mouseReleased",
        x: Math.round(x),
        y: Math.round(y),
        button: "left",
        clickCount: 1
    });
}

async function resolveCumulativeOffset(tabId, frameId) {
    let totalX = 0;
    let totalY = 0;
    let currentFrameId = frameId;

    while (currentFrameId && currentFrameId !== 0) {
        const frameInfo = await chrome.webNavigation.getFrame({ tabId, frameId: currentFrameId });
        if (!frameInfo) break;
        const parentFrameId = frameInfo.parentFrameId;

        const rect = await new Promise((resolve) => {
            chrome.tabs.sendMessage(
                tabId,
                { action: "FIND_CHILD_FRAME_RECT", frameUrl: frameInfo.url },
                { frameId: parentFrameId },
                (res) => {
                    if (chrome.runtime.lastError || !res) resolve(null);
                    else resolve(res);
                }
            );
        });

        if (rect) {
            totalX += rect.left;
            totalY += rect.top;
        }
        currentFrameId = parentFrameId;
    }

    return { offsetX: totalX, offsetY: totalY };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === "GET_CONFIG") {
        sendResponse(runtimeConfig);
        return false;
    }

    if (msg.action === "GET_FRAME_OFFSET") {
        const tabId = sender?.tab?.id;
        const frameId = sender?.frameId ?? 0;
        if (!tabId || frameId === 0) {
            sendResponse({ offsetX: 0, offsetY: 0 });
            return false;
        }
        resolveCumulativeOffset(tabId, frameId)
            .then((offset) => sendResponse(offset))
            .catch(() => sendResponse({ offsetX: 0, offsetY: 0 }));
        return true;
    }

    if (msg.action === "TRUSTED_CLICK") {
        const tabId = sender?.tab?.id;
        const frameId = sender?.frameId ?? 0;
        if (!tabId) {
            sendResponse({ ok: false, error: "No tabId" });
            return false;
        }
        resolveCumulativeOffset(tabId, frameId)
            .then(({ offsetX, offsetY }) => dispatchTrustedCdpClick(tabId, msg.x + offsetX, msg.y + offsetY))
            .then(() => sendResponse({ ok: true }))
            .catch((err) => sendResponse({ ok: false, error: err.message }));
        return true;
    }

    if (msg.action === "CAPTURE_TAB") {
        const windowId = sender?.tab?.windowId ?? null;
        chrome.tabs.captureVisibleTab(windowId, { format: "png" }, (dataUrl) => {
            if (chrome.runtime.lastError) {
                sendResponse({ ok: false, error: chrome.runtime.lastError.message });
            } else {
                sendResponse({ ok: true, dataUrl });
            }
        });
        return true;
    }

    if (msg.action === "BRIDGE_CALL") {
        const url = `${runtimeConfig.serverUrl}${msg.path}`;
        const opts = {
            method: msg.method || "POST",
            headers: {
                "Content-Type": "application/json",
                "X-API-Key": runtimeConfig.apiKey
            }
        };
        if (msg.body) {
            opts.body = JSON.stringify(msg.body);
        }

        fetch(url, opts)
            .then(async (res) => {
                if (!res.ok) {
                    throw new Error(`HTTP ${res.status}: ${await res.text()}`);
                }
                return res.json();
            })
            .then((data) => sendResponse({ ok: true, data }))
            .catch((err) => sendResponse({ ok: false, error: err.message }));
        return true;
    }
});