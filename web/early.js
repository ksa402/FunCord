// Before anything is drawn: what this browser remembers, and the few words that differ from the Windows program.
{
  let kept = {}; try { kept = JSON.parse(localStorage.getItem("engine")) || {}; } catch {}
  window.FUNCORD_THEME = localStorage.getItem("look") || "dark"; if (kept.lang) window.FUNCORD_LANG = kept.lang;
  window.FUNCORD_WORDS = {
    winDefault: ["الافتراضي في جهازك", "Your device's default"], withSound: ["مع الصوت إذا أمكن", "With sound where possible"],
    haveAccount: ["عندي حساب من جهاز ثانٍ", "I have an account from another device"], keyText: ["في جهازك الأول: الإعدادات، بروفايلك، ثم «انسخ مفتاح الحساب». والصقه هنا.", "On your other device: Settings, Profile, Copy account key. Paste it here."],
    keyReplace: ["اسمك وسيرفراتك الحالية في هذا الجهاز بتتبدل.", "The name and servers on this device will be replaced."], signText: ["ادخل مرة وحدة، وسيرفراتك وأصحابك وصورتك ترجع لك في أي جهاز. ما نطلب إيميلك من قوقل ولا يشوفه أحد.", "Sign in once, and your servers, friends and picture follow you to any device. We never ask Google for your e-mail, so nobody can see it."],
    signedText: ["داخل بحساب قوقل. سيرفراتك وأصحابك محفوظين، وتلقاهم في أي جهاز تدخل منه.", "Signed in with Google. Your servers and friends are saved and follow you to any device."], signedOut: ["انتهى دخولك بهذا الجهاز. ادخل مرة ثانية.", "You were signed out on this device. Sign in again."],
    sHere: ["تعذر عرض الشير على هذا الجهاز.", "This device can't show the screen."], tooSlow: ["جهازك ما يلحق على كل الشيرات. أغلق وحدة منها أو اطلب دقة أقل.", "Your device can't keep up. Close a screen or ask for a lower quality."],
    devBlocked: ["{0} غير مسموح. اسمح له من إعدادات الموقع في المتصفح.", "The {0} is blocked. Allow it in the browser's settings for this site."], pickTitle: ["شارك شاشتك", "Share your screen"], pickFail: ["ما بدأت المشاركة.", "Sharing did not start."],
    tVoice: ["الصوت", "Voice"], tLook: ["المظهر", "Look"], // short, for the row of a phone
    signWait: ["ننقلك إلى قوقل…", "Taking you to Google…"],
  };
  // Pinching belongs to the pictures, not to the page.
  for (const e of ["gesturestart", "gesturechange"]) addEventListener(e, (x) => x.preventDefault(), { passive: false });
}
