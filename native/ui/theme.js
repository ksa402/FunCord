// Before anything is drawn: looks and language.
document.documentElement.dataset.theme = window.SHOOF_THEME || "dark";
window.SHOOF_LANG ||= navigator.language.startsWith("ar") ? "ar" : "en";
document.documentElement.lang = window.SHOOF_LANG; document.documentElement.dir = window.SHOOF_LANG === "ar" ? "rtl" : "ltr";
