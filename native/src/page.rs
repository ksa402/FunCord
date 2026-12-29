//! Notices when the program that draws the page dies.
use funcord_core::log;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use webview2_com::ProcessFailedEventHandler;
use windows::core::{Interface, PWSTR};

/// Calls `died` whenever the page is gone. Everything else that fails WebView2 starts again by itself.
pub unsafe fn guard(controller: &ICoreWebView2Controller, died: impl Fn() + 'static) {
    let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| unsafe {
        let Some(args) = args else { return Ok(()) };
        let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
        args.ProcessFailedKind(&mut kind)?;
        let (mut reason, mut code) = (COREWEBVIEW2_PROCESS_FAILED_REASON::default(), 0);
        if let Ok(a) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
            let _ = a.Reason(&mut reason);
            let _ = a.ExitCode(&mut code);
        }
        let mut module = PWSTR::null();
        if let Ok(a) = args.cast::<ICoreWebView2ProcessFailedEventArgs3>() {
            let _ = a.FailureSourceModulePath(&mut module);
        }
        let module = webview2_com::take_pwstr(module);
        log::line(&format!("page program failed: kind {} reason {} code {code:#x} {module}", kind.0, reason.0));
        if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED {
            died();
        }
        Ok(())
    }));
    unsafe {
        let mut token = 0;
        if let Ok(w) = controller.CoreWebView2() {
            let _ = w.add_ProcessFailed(&handler, &mut token);
        }
    }
}
