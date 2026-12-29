// Before anything is drawn: looks and language.
document.documentElement.dataset.theme = window.FUNCORD_THEME || "dark";
window.FUNCORD_LANG ||= navigator.language.startsWith("ar") ? "ar" : "en";
document.documentElement.lang = window.FUNCORD_LANG; document.documentElement.dir = window.FUNCORD_LANG === "ar" ? "rtl" : "ltr";
