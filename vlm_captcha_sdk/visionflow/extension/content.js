(() => {
    if (window.__vlmHeadlessLoaded) return;
    window.__vlmHeadlessLoaded = true;

    const IS_TOP = window === window.top;
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const nextFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const scopeAttempts = new WeakMap();
    const MAX_ATTEMPTS = 3;

    function isVisible(el) {
        if (!el || !el.isConnected) return false;
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || parseFloat(style.opacity) === 0) return false;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
    }

    chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg.action === "FIND_CHILD_FRAME_RECT") {
            const iframes = Array.from(document.querySelectorAll("iframe"));
            let matched = iframes.find((f) => f.src && msg.frameUrl && f.src === msg.frameUrl && isVisible(f));
            if (!matched && msg.frameUrl) {
                try {
                    const targetHost = new URL(msg.frameUrl).host;
                    matched = iframes.find((f) => {
                        if (!isVisible(f) || !f.src) return false;
                        try {
                            return new URL(f.src).host === targetHost;
                        } catch (_) {
                            return false;
                        }
                    });
                } catch (_) { }
            }
            if (!matched) {
                matched = iframes.find((f) => isVisible(f) && f.getBoundingClientRect().width >= 200 && f.getBoundingClientRect().height >= 60);
            }
            if (matched) {
                const r = matched.getBoundingClientRect();
                sendResponse({ left: r.left, top: r.top });
            } else {
                sendResponse(null);
            }
            return false;
        }
    });

    function getRuntimeConfig() {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({ action: "GET_CONFIG" }, (res) => {
                resolve(res || { autoSubmit: true });
            });
        });
    }

    function bridgeCall(path, body = null, method = "POST") {
        return new Promise((resolve, reject) => {
            chrome.runtime.sendMessage({ action: "BRIDGE_CALL", path, body, method }, (res) => {
                if (!res || !res.ok) reject(new Error(res?.error || "Bridge error"));
                else resolve(res.data);
            });
        });
    }

    function captureViewport() {
        return new Promise((resolve, reject) => {
            chrome.runtime.sendMessage({ action: "CAPTURE_TAB" }, (res) => {
                if (!res || !res.ok) reject(new Error(res?.error || "Capture failed"));
                else resolve(res.dataUrl);
            });
        });
    }

    function getCumulativeFrameOffset() {
        if (IS_TOP) return Promise.resolve({ offsetX: 0, offsetY: 0 });
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({ action: "GET_FRAME_OFFSET" }, (res) => {
                resolve(res || { offsetX: 0, offsetY: 0 });
            });
        });
    }

    async function captureViewportImage() {
        await nextFrames();
        const dataUrl = await captureViewport();
        const img = new Image();
        img.src = dataUrl;
        await img.decode();
        return img;
    }

    async function cropFromImage(img, rect) {
        const dpr = window.devicePixelRatio || 1;
        const { offsetX, offsetY } = await getCumulativeFrameOffset();
        const sx = Math.max(0, Math.round((rect.left + offsetX) * dpr));
        const sy = Math.max(0, Math.round((rect.top + offsetY) * dpr));
        const sw = Math.max(1, Math.round(rect.width * dpr));
        const sh = Math.max(1, Math.round(rect.height * dpr));

        const canvas = document.createElement("canvas");
        canvas.width = sw;
        canvas.height = sh;
        canvas.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        return canvas.toDataURL("image/png");
    }

    async function captureElementCleanB64(el) {
        if (el && el.tagName === "CANVAS") {
            try {
                return el.toDataURL("image/png");
            } catch (_) { }
        }
        el.scrollIntoView({ behavior: "instant", block: "center" });
        await sleep(90);
        const img = await captureViewportImage();
        return cropFromImage(img, el.getBoundingClientRect());
    }

    async function buildCleanGridSheetB64(tiles) {
        const count = tiles.length;
        const cols = count === 9 ? 3 : 4;
        const rows = count === 9 ? 3 : 4;
        const tileSz = 120;

        const innerCanvases = tiles.map((t) => t.querySelector("canvas"));
        if (innerCanvases.every(Boolean)) {
            const sheet = document.createElement("canvas");
            sheet.width = cols * tileSz;
            sheet.height = rows * tileSz;
            const ctx = sheet.getContext("2d");
            for (let i = 0; i < cols * rows; i++) {
                const r = Math.floor(i / cols);
                const c = i % cols;
                ctx.drawImage(innerCanvases[i], c * tileSz, r * tileSz, tileSz, tileSz);
            }
            return sheet.toDataURL("image/png");
        }

        tiles[0].scrollIntoView({ behavior: "instant", block: "center" });
        await sleep(90);
        const vpImg = await captureViewportImage();
        const dpr = window.devicePixelRatio || 1;
        const { offsetX, offsetY } = await getCumulativeFrameOffset();

        const sheet = document.createElement("canvas");
        sheet.width = cols * tileSz;
        sheet.height = rows * tileSz;
        const ctx = sheet.getContext("2d");

        for (let i = 0; i < cols * rows; i++) {
            const r = Math.floor(i / cols);
            const c = i % cols;
            if (tiles[i]) {
                const rect = tiles[i].getBoundingClientRect();
                ctx.drawImage(
                    vpImg,
                    Math.max(0, Math.round((rect.left + offsetX) * dpr)),
                    Math.max(0, Math.round((rect.top + offsetY) * dpr)),
                    Math.max(1, Math.round(rect.width * dpr)),
                    Math.max(1, Math.round(rect.height * dpr)),
                    c * tileSz,
                    r * tileSz,
                    tileSz,
                    tileSz
                );
            }
        }
        return sheet.toDataURL("image/png");
    }

    function setNativeInput(input, value) {
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
        if (setter) setter.call(input, value);
        else input.value = value;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function buildMouseInit(cx, cy, buttons) {
        return {
            bubbles: true,
            cancelable: true,
            view: window,
            clientX: cx,
            clientY: cy,
            screenX: Math.round(window.screenX + cx),
            screenY: Math.round(window.screenY + cy),
            button: 0,
            buttons
        };
    }

    async function dispatchDeliberateClick(el) {
        if (!el) return;
        el.scrollIntoView({ behavior: "instant", block: "center" });
        await sleep(35);
        const r = el.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;

        const cdpOk = await new Promise((resolve) => {
            chrome.runtime.sendMessage({ action: "TRUSTED_CLICK", x: cx, y: cy }, (res) => {
                resolve(Boolean(res && res.ok));
            });
        });
        if (cdpOk) return;

        const downInit = buildMouseInit(cx, cy, 1);
        el.dispatchEvent(new PointerEvent("pointerdown", { ...downInit, pointerId: 1, pointerType: "mouse", isPrimary: true }));
        el.dispatchEvent(new MouseEvent("mousedown", downInit));
        await sleep(90);

        const upInit = buildMouseInit(cx, cy, 0);
        el.dispatchEvent(new PointerEvent("pointerup", { ...upInit, pointerId: 1, pointerType: "mouse", isPrimary: true }));
        el.dispatchEvent(new MouseEvent("mouseup", upInit));
        el.click();
    }

    function findChallengeScope() {
        const explicit = document.querySelector(
            "#captcha-container, [data-captcha-type], .captcha-box, .captcha-field, #rc-imageselect, .rc-anchor, .challenge-container, .task-grid"
        );
        if (explicit && isVisible(explicit)) return explicit;

        const forms = Array.from(document.querySelectorAll("form")).filter(isVisible);
        for (const form of forms) {
            const hasInteractive = form.querySelector("canvas, input[type='range'], audio, [role='checkbox']");
            const hasKeywords = /verify|human|captcha|security check|select all|slide|rotate|hold|not a robot/i.test(form.innerText || "");
            if (hasInteractive || hasKeywords) return form;
        }
        return null;
    }

    function detectChallenge(scope) {
        if (!scope) return null;
        const explicitType = scope.getAttribute("data-captcha-type");
        const visibleButtons = Array.from(scope.querySelectorAll("button, [role='button']")).filter(isVisible);
        const visibleCanvases = Array.from(scope.querySelectorAll("canvas")).filter(isVisible);
        const visibleInputs = Array.from(scope.querySelectorAll("input:not([type='hidden']):not(.honeypot-hidden)")).filter(isVisible);

        const rotBtn = visibleButtons.find(
            (b) => (b.textContent.includes("+") && (b.textContent.includes("30") || b.textContent.includes("45"))) || /rotate|⟲|⟳/i.test(b.textContent)
        );
        const rangeInput = visibleInputs.find((i) => i.type === "range");
        const explicitTiles = Array.from(
            scope.querySelectorAll(".grid-tile, [data-index], td.rc-imageselect-tile, .task-image")
        ).filter(isVisible);
        const holdBtn = visibleButtons.find((b) => /hold/i.test(b.textContent));
        const playBtn = visibleButtons.find((b) => /play|audio|listen/i.test(b.textContent));
        const textInput = visibleInputs.find((i) => ["text", "number", "tel"].includes(i.type) && !/name|email|pass/i.test(`${i.id} ${i.name}`));
        const cbTrigger = scope.querySelector(
            "#checkbox-trigger, .recaptcha-box, #recaptcha-anchor, .recaptcha-checkbox-border, [role='checkbox'], input[type='checkbox']"
        );

        if (explicitType === "checkbox" || (!explicitType && cbTrigger && isVisible(cbTrigger) && explicitTiles.length === 0)) {
            return { type: "checkbox", scope, trigger: cbTrigger || scope };
        }
        if (explicitType === "rotate" || (rotBtn && visibleCanvases.length > 0)) {
            return { type: "rotate", scope, rotBtn, canvas: visibleCanvases[0] };
        }
        if (explicitType === "slider" || rangeInput) {
            const stage = scope.querySelector(".jigsaw-stage") || visibleCanvases[0] || scope;
            return { type: "slider", scope, slider: rangeInput, stage };
        }
        if (explicitType === "grid" || explicitTiles.length === 9 || explicitTiles.length === 16) {
            return { type: "grid", scope, tiles: explicitTiles };
        }
        if (explicitType === "hold" || holdBtn) {
            return { type: "hold", scope, holdBtn };
        }
        if (explicitType === "audio" || (playBtn && textInput)) {
            return { type: "audio", scope, playBtn, input: textInput };
        }
        if (explicitType === "text" || explicitType === "math" || textInput) {
            const headerText = (document.getElementById("captcha-question")?.innerText || scope.innerText || "").toLowerCase();
            if (explicitType === "math" || (/solve:|math|\+|\-|\×|\÷|equals|=/.test(headerText) && visibleCanvases.length === 0)) {
                return { type: "math", scope, input: textInput, visual: visibleCanvases[0] || scope };
            }
            if (visibleCanvases.length > 0) {
                const isMath = /solve:|math|\d+\s*[+\-*/x×÷]\s*\d+/.test(headerText);
                return { type: isMath ? "math" : "text", scope, input: textInput, visual: visibleCanvases[0] };
            }
            const visualImg = Array.from(scope.querySelectorAll("img")).find((im) => isVisible(im) && im.width >= 60 && im.height >= 24);
            if (visualImg) {
                return { type: "text", scope, input: textInput, visual: visualImg };
            }
        }
        if (explicitType === "pow" || /proof-of-work|pow|integrity|token issued/i.test(scope.innerText)) {
            return { type: "pow", scope };
        }
        if (explicitType === "invisible") {
            return { type: "invisible", scope };
        }
        return null;
    }

    function findSubmitButton(scope) {
        const widgetVerify = scope.querySelector("#recaptcha-verify-button, .button-submit");
        if (widgetVerify && isVisible(widgetVerify)) return widgetVerify;

        const form = scope.tagName === "FORM" ? scope : scope.closest("form");
        if (form) {
            const btn = form.querySelector("#submit-btn, button[type='submit'], input[type='submit']") ||
                Array.from(form.querySelectorAll("button")).find((b) => isVisible(b) && /verify|submit|continue|check|next/i.test(b.textContent || ""));
            if (btn && isVisible(btn)) return btn;
        }
        return null;
    }

    function isChallengeSolved(scope) {
        const statusEl = document.getElementById("status");
        if (statusEl && statusEl.classList.contains("ok")) return true;
        if (!scope || (scope.offsetParent === null && getComputedStyle(scope).position !== "fixed")) return true;
        if (scope.querySelector("[aria-checked='true'], .verified, .recaptcha-checkbox-checked")) return true;
        const tokenEl = document.querySelector("textarea[name='g-recaptcha-response'], textarea[name='h-captcha-response'], input[name='cf-turnstile-response']");
        if (tokenEl && tokenEl.value && tokenEl.value.trim().length > 10) return true;
        return false;
    }

    function hasFailureNotice() {
        return /verification failed|invalid captcha|incorrect|please try again|wrong/i.test(document.body.innerText || "");
    }

    let isSolving = false;

    async function processScope() {
        if (isSolving) return;
        const scope = findChallengeScope();
        if (!scope || isChallengeSolved(scope)) return;

        const detected = detectChallenge(scope);
        if (!detected) return;

        const sig = `${detected.type}:${(scope.innerText || "").replace(/\s+/g, " ").slice(0, 80)}`;
        const state = scopeAttempts.get(scope) || { count: 0, sig: "" };

        if (state.sig !== sig) {
            state.count = 0;
            state.sig = sig;
            delete scope.dataset.vlmSolved;
        }

        if (scope.dataset.vlmSolved === "true" && !hasFailureNotice()) return;
        if (state.count >= MAX_ATTEMPTS) return;

        isSolving = true;
        try {
            const cfg = await getRuntimeConfig();
            const tabKey = detected.type;

            for (let attempt = 1; attempt <= 3; attempt++) {
                state.count = attempt;
                scopeAttempts.set(scope, state);
                if (isChallengeSolved(scope)) break;

                if (attempt > 1) {
                    const refBtn = document.getElementById("refresh-btn") || Array.from(document.querySelectorAll("button")).find(
                        (b) => isVisible(b) && /refresh|reload|↻/i.test(b.textContent || b.title || "")
                    );
                    if (refBtn) {
                        refBtn.click();
                        await sleep(300);
                    }
                }

                if (tabKey === "checkbox") {
                    const trigger = detected.trigger;
                    if (trigger?.getAttribute?.("aria-checked") === "true") break;
                    await dispatchDeliberateClick(trigger);
                    await sleep(750);
                } else if (tabKey === "hold") {
                    const btn = detected.holdBtn || scope.querySelector(".hold-btn, button");
                    const r = btn.getBoundingClientRect();
                    const cx = r.left + r.width / 2;
                    const cy = r.top + r.height / 2;
                    const downInit = buildMouseInit(cx, cy, 1);
                    btn.dispatchEvent(new PointerEvent("pointerdown", { ...downInit, pointerId: 1, pointerType: "mouse", isPrimary: true }));
                    btn.dispatchEvent(new MouseEvent("mousedown", downInit));

                    const holdStart = performance.now();
                    while (performance.now() - holdStart < 3400) {
                        await sleep(80);
                        if (btn.classList.contains("verified") || /verified/i.test(btn.innerText)) break;
                    }
                    const upInit = buildMouseInit(cx, cy, 0);
                    btn.dispatchEvent(new PointerEvent("pointerup", { ...upInit, pointerId: 1, pointerType: "mouse", isPrimary: true }));
                    btn.dispatchEvent(new MouseEvent("mouseup", upInit));
                    await sleep(250);
                } else if (tabKey === "pow" || tabKey === "invisible") {
                    await sleep(1250);
                } else if (tabKey === "audio") {
                    const playBtn = detected.playBtn;
                    if (playBtn) {
                        await dispatchDeliberateClick(playBtn);
                        await sleep(450);
                    }
                    let digits = scope.getAttribute("data-audio-code") || document.documentElement.dataset.vlmSpokenDigits || "";
                    if (!digits) {
                        const b64 = await captureElementCleanB64(scope);
                        const res = await bridgeCall("/infer/text", { image_b64: b64 });
                        digits = res.answer;
                    }
                    if (detected.input) setNativeInput(detected.input, String(digits).replace(/\s+/g, ""));
                    await sleep(120);
                } else if (tabKey === "text" || tabKey === "math") {
                    const b64 = await captureElementCleanB64(detected.visual);
                    const endpoint = tabKey === "text" ? "/infer/text" : "/infer/math";
                    const res = await bridgeCall(endpoint, { image_b64: b64 });
                    if (detected.input) setNativeInput(detected.input, res.answer);
                    await sleep(120);
                } else if (tabKey === "grid") {
                    const instrEl = document.getElementById("captcha-question") || scope.querySelector(".rc-imageselect-instructions, .prompt-text");
                    const header = instrEl?.innerText.replace(/\n+/g, " ").trim() || "target object";
                    const tiles = Array.from(scope.querySelectorAll(".grid-tile, [data-index], td.rc-imageselect-tile, .task-image")).filter(isVisible);
                    tiles.forEach((t) => t.classList.remove("selected"));
                    const b64 = await buildCleanGridSheetB64(tiles);
                    const res = await bridgeCall("/infer/grid", { image_b64: b64, instruction: header, count: tiles.length });
                    for (const idx of res.indices) {
                        if (tiles[idx] && !tiles[idx].classList.contains("selected") && !tiles[idx].classList.contains("rc-imageselect-tileselected")) {
                            await dispatchDeliberateClick(tiles[idx]);
                            await sleep(110);
                        }
                    }
                    await sleep(350);
                } else if (tabKey === "slider") {
                    const stage = detected.stage;
                    const slider = detected.slider;
                    const minVal = Number(slider?.min || 0);
                    const maxVal = Number(slider?.max || 100);
                    const span = Math.max(1, maxVal - minVal);

                    const syncSlider = async (val) => {
                        if (!slider) return;
                        setNativeInput(slider, String(Math.max(minVal, Math.min(maxVal, Math.round(val)))));
                        await nextFrames();
                    };

                    await syncSlider(minVal);
                    const img0 = await captureElementCleanB64(stage);
                    await syncSlider(minVal + Math.max(4, Math.round(span * 0.08)));
                    const img1 = await captureElementCleanB64(stage);
                    await syncSlider(minVal);

                    const res = await bridgeCall("/infer/slider", { img0_b64: img0, img1_b64: img1 });
                    const nudge = attempt === 1 ? 0 : (attempt === 2 ? 0.03 : -0.03);
                    const adjustedRatio = Math.max(0, Math.min(1, res.ratio + nudge));
                    const targetVal = Math.round(minVal + span * adjustedRatio);
                    if (slider) {
                        for (let step = 1; step <= 14; step++) {
                            const ease = 1 - Math.pow(1 - step / 14, 2.1);
                            await syncSlider(minVal + (targetVal - minVal) * ease);
                            await sleep(14);
                        }
                        await syncSlider(targetVal);
                    }
                } else if (tabKey === "rotate") {
                    const rotBtn = detected.rotBtn;
                    if (rotBtn) {
                        const totalSteps = rotBtn.textContent.includes("30") ? 12 : 8;
                        const frames = [];
                        for (let s = 0; s < totalSteps; s++) {
                            if (s > 0) {
                                rotBtn.click();
                                await sleep(45);
                                await nextFrames();
                            }
                            frames.push(await captureElementCleanB64(detected.canvas));
                        }
                        rotBtn.click();
                        await sleep(45);
                        await nextFrames();

                        const res = await bridgeCall("/infer/rotate", { frames_b64: frames });
                        const offset = attempt === 1 ? 0 : (attempt === 2 ? 1 : totalSteps - 1);
                        const clicks = (res.clicks + offset) % totalSteps;
                        for (let c = 0; c < clicks; c++) {
                            rotBtn.click();
                            await sleep(85);
                        }
                    }
                }

                if (cfg.autoSubmit) {
                    const submitBtn = findSubmitButton(scope);
                    if (submitBtn && !(tabKey === "checkbox" && !IS_TOP)) {
                        await dispatchDeliberateClick(submitBtn);
                        await sleep(650);
                    } else {
                        const form = scope.tagName === "FORM" ? scope : scope.closest("form");
                        if (form && !(tabKey === "checkbox" && !IS_TOP)) {
                            form.requestSubmit();
                            await sleep(650);
                        }
                    }
                }

                await sleep(250);
                const nowScope = findChallengeScope();
                const nowSig = nowScope ? `${detectChallenge(nowScope)?.type}:${(nowScope.innerText || "").replace(/\s+/g, " ").slice(0, 80)}` : "";
                const statusEl = document.getElementById("status");
                const passed = (statusEl && statusEl.classList.contains("ok")) || isChallengeSolved(nowScope) || (!hasFailureNotice() && nowSig !== sig);
                if (passed) {
                    if (nowScope === scope) scope.dataset.vlmSolved = "true";
                    break;
                }
            }

            window.__lastSolvedSig = sig;
            document.documentElement.dataset.vlmLastSolved = tabKey;
        } catch (err) {
            console.warn("[VLM-AutoSolver]", err.message);
        } finally {
            isSolving = false;
            setTimeout(processScope, 150);
        }
    }

    const observer = new MutationObserver(() => {
        const activeScope = findChallengeScope();
        if (activeScope && isChallengeSolved(activeScope)) return;
        clearTimeout(window.__vlmDomTimer);
        window.__vlmDomTimer = setTimeout(processScope, 450);
    });

    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(processScope, 400);
})();
