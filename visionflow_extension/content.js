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

        const candidates = Array.from(document.querySelectorAll("form, section, main, div")).filter((el) => {
            if (!isVisible(el)) return false;
            const r = el.getBoundingClientRect();
            if (r.width < 180 || r.height < 60 || r.width > window.innerWidth * 0.95) return false;
            const hasWidget = el.querySelector("canvas, input[type='range'], audio, [role='checkbox'], .robot-box, .tile-btn");
            const hasText = /verify|human|captcha|not a robot|select all|slide|rotate|hold|drop key|math|challenge/i.test(el.innerText || "");
            return hasWidget && hasText;
        });

        candidates.sort((a, b) => {
            const ra = a.getBoundingClientRect();
            const rb = b.getBoundingClientRect();
            return (ra.width * ra.height) - (rb.width * rb.height);
        });
        return candidates[0] || null;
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
            scope.querySelectorAll(".grid-tile, .tile-btn, [data-index], td.rc-imageselect-tile, .task-image")
        ).filter(isVisible);
        const holdBtn = visibleButtons.find((b) => /hold/i.test(b.textContent));
        const playBtn = visibleButtons.find((b) => /play|audio|listen|speak/i.test(b.textContent));
        const draggableEl = scope.querySelector("[draggable='true']");
        const dropTargetEl = scope.querySelector("[data-drop], .drop-target, .dropzone, [aria-dropeffect]");
        const optionButtons = visibleButtons.filter(
            (b) => !isExcludedAction(buttonText(b)) && !isConfirmAction(buttonText(b)) && !b.classList.contains("pill")
        );
        const shapeButtons = optionButtons.filter((b) => b.querySelector("svg, canvas") || b.classList.contains("shape-btn"));
        const seqButtons = optionButtons.filter((b) => (b.textContent || "").trim().length > 0 && !b.querySelector("svg, canvas"));
        const textInput = visibleInputs.find((i) => ["text", "number", "tel"].includes(i.type) && !/name|email|pass|phone|user/i.test(`${i.id} ${i.name} ${i.placeholder}`));
        const cbTrigger = scope.querySelector(
            "#checkbox-trigger, .robot-box, .recaptcha-box, #recaptcha-anchor, .recaptcha-checkbox-border, [role='checkbox'], input[type='checkbox']"
        );

        if (explicitType === "checkbox" || (!explicitType && cbTrigger && isVisible(cbTrigger) && explicitTiles.length === 0 && /not a robot|human/i.test(scope.innerText))) {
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
        if (explicitType === "dragDrop" || (draggableEl && isVisible(draggableEl))) {
            const target = (dropTargetEl && isVisible(dropTargetEl)) ? dropTargetEl : Array.from(scope.querySelectorAll("div, section")).find((el) => el !== draggableEl && !el.contains(draggableEl) && isVisible(el) && /drop/i.test(el.innerText || ""));
            if (draggableEl && target) {
                return { type: "dragDrop", scope, draggable: draggableEl, dropTarget: target };
            }
        }
        if (explicitType === "shape" || (shapeButtons.length >= 2 && shapeButtons.length <= 12)) {
            return { type: "shape", scope, buttons: shapeButtons.length >= 2 ? shapeButtons : optionButtons };
        }
        if (explicitType === "sequence" || (seqButtons.length >= 2 && /order|sequence|in order/i.test(scope.innerText || ""))) {
            return { type: "sequence", scope, buttons: seqButtons };
        }
        if (explicitType === "hold" || holdBtn) {
            return { type: "hold", scope, holdBtn };
        }
        if (explicitType === "audio" || (playBtn && textInput)) {
            return { type: "audio", scope, playBtn, input: textInput };
        }
        if (explicitType === "text" || explicitType === "math" || textInput) {
            const headerText = (scope.innerText || "").toLowerCase();
            if (explicitType === "math" || (/solve:|math|\d+\s*[+\-×÷*\/]\s*\d+\s*=\s*\?/i.test(headerText) && visibleCanvases.length === 0)) {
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

    function buttonText(el) {
        return `${el.textContent || ""} ${el.value || ""} ${el.getAttribute("aria-label") || ""} ${el.title || ""}`.replace(/\s+/g, " ").trim().toLowerCase();
    }

    function isExcludedAction(txt) {
        return /create account|sign up|signup|register|login|log in|logout|cancel|close|hold|new challenge|refresh|reload|restore|reset|show|hide|prev|previous|next|play|audio|listen|speak|caption|fallback/.test(txt);
    }

    function isConfirmAction(txt) {
        return /verify|check|confirm|validate|proceed|done|apply|complete|solve|send|submit|ok|go|continue/.test(txt);
    }

    function centerDistance(el, anchor) {
        if (!anchor) return 9999;
        const a = el.getBoundingClientRect();
        const b = anchor.getBoundingClientRect();
        return Math.hypot((a.left + a.width / 2) - (b.left + b.width / 2), (a.top + a.height / 2) - (b.top + b.height / 2));
    }

    function findActionButton(scope, anchorEl) {
        const candidates = Array.from(document.querySelectorAll("button, input[type='button'], input[type='submit'], [role='button']"))
            .filter(isVisible)
            .map((btn) => {
                const txt = buttonText(btn);
                if (isExcludedAction(txt)) return null;
                if (btn.classList.contains("tile-btn") || btn.classList.contains("pill") || btn.classList.contains("chip-btn") || btn.classList.contains("shape-btn")) return null;

                let score = 0;
                const insideScope = scope.contains(btn);
                const isSubmit = btn.type === "submit";
                const dist = centerDistance(btn, anchorEl || scope);

                if (insideScope) score += 60;
                if (!isSubmit) score += 35;
                if (isConfirmAction(txt)) score += 40;
                if (/verify|check|validate|confirm/.test(txt)) score += 35;
                if (/verify|check|validate|confirm|btn-verify/.test(`${btn.id} ${btn.className}`.toLowerCase())) score += 25;
                if (dist < 220) score += 25;
                else if (dist < 420) score += 10;

                if (score <= 0) return null;
                return { btn, score, dist, insideScope, isSubmit, txt };
            })
            .filter(Boolean);

        candidates.sort((a, b) => (b.score - a.score) || (a.dist - b.dist));

        const preferred = candidates.find((c) => !c.isSubmit && (c.insideScope || isConfirmAction(c.txt)));
        if (preferred) {
            console.log("[VLM] Selected action button:", preferred.txt, "score=", preferred.score);
            return preferred.btn;
        }

        const anyNonExcluded = candidates[0];
        if (anyNonExcluded) {
            console.log("[VLM] Selected fallback button:", anyNonExcluded.txt, "score=", anyNonExcluded.score);
            return anyNonExcluded.btn;
        }

        const form = scope.tagName === "FORM" ? scope : scope.closest("form");
        const submitBtn = form ? form.querySelector("button[type='submit'], input[type='submit']") : null;
        if (submitBtn) {
            console.log("[VLM] Falling back to form submit:", buttonText(submitBtn));
        }
        return submitBtn || null;
    }

    function isChallengeSolved(scope) {
        if (!scope || (scope.offsetParent === null && getComputedStyle(scope).position !== "fixed")) return true;
        if (scope.querySelector("[aria-checked='true'], .verified, .checked, .recaptcha-checkbox-checked")) return true;
        if (/verified\s*✓|verification passed|puzzle piece aligned|math answer is correct|text captcha matched|human check passed/i.test(scope.innerText || "")) return true;
        const tokenEl = document.querySelector("textarea[name='g-recaptcha-response'], textarea[name='h-captcha-response'], input[name='cf-turnstile-response']");
        if (tokenEl && tokenEl.value && tokenEl.value.trim().length > 10) return true;
        return false;
    }

    function hasFailureNotice() {
        return /verification failed|invalid captcha|incorrect|please try again|wrong|not aligned/i.test(document.body.innerText || "");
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
            const anchorEl = detected.input || detected.visual || detected.slider || detected.canvas || detected.trigger || scope;

            for (let attempt = 1; attempt <= 3; attempt++) {
                state.count = attempt;
                scopeAttempts.set(scope, state);
                if (isChallengeSolved(scope)) break;

                if (attempt > 1 && hasFailureNotice()) {
                    const refBtn = Array.from(document.querySelectorAll("button")).find(
                        (b) => isVisible(b) && /refresh|reload|new challenge|↻/i.test(buttonText(b))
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
                        const captionBtn = Array.from(scope.querySelectorAll("button, [role='button']")).find(
                            (b) => isVisible(b) && b !== playBtn && /caption|transcript|fallback|show/i.test(buttonText(b))
                        );
                        if (captionBtn) {
                            await dispatchDeliberateClick(captionBtn);
                            await sleep(200);
                            digits = scope.getAttribute("data-audio-code") || document.documentElement.dataset.vlmSpokenDigits || "";
                        }
                    }
                    if (!digits) {
                        const b64 = await captureElementCleanB64(scope);
                        const res = await bridgeCall("/infer/text", { image_b64: b64 });
                        digits = res.answer;
                    }
                    if (detected.input) setNativeInput(detected.input, String(digits).replace(/\s+/g, ""));
                    await sleep(120);
                } else if (tabKey === "sequence") {
                    const buttons = detected.buttons || [];
                    const btnSet = new Set(buttons);
                    const clone = scope.cloneNode(true);
                    const origBtns = Array.from(scope.querySelectorAll("button, [role='button']"));
                    const cloneBtns = Array.from(clone.querySelectorAll("button, [role='button']"));
                    origBtns.forEach((b, i) => {
                        if (btnSet.has(b) && cloneBtns[i]) cloneBtns[i].remove();
                    });
                    const promptText = (clone.innerText || clone.textContent || "").toLowerCase();
                    const ordered = buttons
                        .map((btn) => {
                            const label = (btn.textContent || "").trim().toLowerCase();
                            const pos = label ? promptText.indexOf(label) : -1;
                            return { btn, pos };
                        })
                        .filter((item) => item.pos !== -1)
                        .sort((a, b) => a.pos - b.pos)
                        .map((item) => item.btn);
                    for (const btn of ordered) {
                        await dispatchDeliberateClick(btn);
                        await sleep(120);
                    }
                    await sleep(200);
                } else if (tabKey === "shape") {
                    const buttons = detected.buttons || [];
                    const instrEl = scope.querySelector(".prompt-text") || scope;
                    const header = instrEl.innerText.replace(/\n+/g, " ").trim() || "target shape";
                    const lowerHeader = header.toLowerCase();
                    const labelMatch = buttons.find((b) => {
                        const lbl = `${b.getAttribute("aria-label") || ""} ${b.title || ""} ${b.dataset?.shape || ""} ${b.dataset?.label || ""} ${b.textContent || ""}`.trim().toLowerCase();
                        return lbl && lowerHeader.includes(lbl);
                    });
                    if (labelMatch) {
                        await dispatchDeliberateClick(labelMatch);
                        await sleep(200);
                    } else if (buttons.length > 0) {
                        const b64 = await buildCleanGridSheetB64(buttons);
                        const res = await bridgeCall("/infer/grid", { image_b64: b64, instruction: header, count: buttons.length });
                        for (const idx of res.indices) {
                            if (buttons[idx]) {
                                await dispatchDeliberateClick(buttons[idx]);
                                await sleep(120);
                            }
                        }
                        await sleep(250);
                    }
                } else if (tabKey === "dragDrop") {
                    const { draggable, dropTarget } = detected;
                    if (draggable && dropTarget) {
                        const dt = typeof DataTransfer !== "undefined" ? new DataTransfer() : null;
                        draggable.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
                        dropTarget.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt }));
                        dropTarget.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt }));
                        dropTarget.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt }));
                        draggable.dispatchEvent(new DragEvent("dragend", { bubbles: true, cancelable: true, dataTransfer: dt }));
                        await sleep(250);
                        if (!isChallengeSolved(scope)) {
                            await dispatchDeliberateClick(dropTarget);
                            await sleep(200);
                        }
                    }
                } else if (tabKey === "text" || tabKey === "math") {
                    const b64 = await captureElementCleanB64(detected.visual);
                    const endpoint = tabKey === "text" ? "/infer/text" : "/infer/math";
                    const res = await bridgeCall(endpoint, { image_b64: b64 });
                    if (detected.input) setNativeInput(detected.input, res.answer);
                    await sleep(120);
                } else if (tabKey === "grid") {
                    const instrEl = scope.querySelector(".rc-imageselect-instructions, .prompt-text") || scope;
                    const header = instrEl.innerText.replace(/\n+/g, " ").trim() || "target object";
                    const tiles = detected.tiles;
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
                    const actionBtn = findActionButton(scope, anchorEl);
                    if (actionBtn && !(tabKey === "checkbox" && !IS_TOP)) {
                        await dispatchDeliberateClick(actionBtn);
                        await sleep(550);
                    }
                }

                await sleep(250);
                const nowScope = findChallengeScope();
                const nowSig = nowScope ? `${detectChallenge(nowScope)?.type}:${(nowScope.innerText || "").replace(/\s+/g, " ").slice(0, 80)}` : "";
                const passed = isChallengeSolved(nowScope) || (!hasFailureNotice() && nowSig !== sig);
                if (passed) {
                    if (nowScope === scope && nowSig === sig) scope.dataset.vlmSolved = "true";
                    break;
                }
            }

            window.__lastSolvedSig = sig;
            document.documentElement.dataset.vlmLastSolved = tabKey;
        } catch (err) {
            console.warn("[VLM-AutoSolver]", err.message);
        } finally {
            isSolving = false;
            setTimeout(processScope, 1500);
        }
    }

    const observer = new MutationObserver(() => {
        clearTimeout(window.__vlmDomTimer);
        window.__vlmDomTimer = setTimeout(processScope, 150);
    });

    const onFormChange = () => {
        clearTimeout(window.__vlmInputTimer);
        window.__vlmInputTimer = setTimeout(processScope, 200);
    };
    document.addEventListener("input", onFormChange, true);
    document.addEventListener("change", onFormChange, true);

    observer.observe(document.documentElement, { childList: true, subtree: true });
    setTimeout(processScope, 50);
})();