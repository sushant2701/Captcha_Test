if (window.speechSynthesis && !window.__vlmHookedSpeech) {
    window.__vlmHookedSpeech = true;
    const origSpeak = window.speechSynthesis.speak.bind(window.speechSynthesis);
    window.speechSynthesis.speak = function (u) {
        const digits = (u.text || "").replace(/\D+/g, "");
        if (digits) {
            document.documentElement.dataset.vlmSpokenDigits = digits;
        }
        return origSpeak(u);
    };
}