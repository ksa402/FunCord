//! Lists what can be shared, with thumbnails.
use crate::capture::wide;
use base64::Engine;
use serde_json::{Value, json};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Dwm::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::System::Threading::GetCurrentProcessId;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{BOOL, PCWSTR};

const W: i32 = 400;
const H: i32 = 225;

pub fn list() -> Vec<Value> {
    let mut out = monitors();
    unsafe extern "system" fn each(hwnd: HWND, list: LPARAM) -> BOOL {
        unsafe { (*(list.0 as *mut Vec<HWND>)).push(hwnd) };
        true.into()
    }
    let mut windows: Vec<HWND> = vec![];
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut windows as *mut _ as isize));
        out.extend(windows.into_iter().filter_map(|h| window(h)));
    }
    out
}

fn monitors() -> Vec<Value> {
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        unsafe { (*(list.0 as *mut Vec<HMONITOR>)).push(m) };
        true.into()
    }
    let mut found: Vec<HMONITOR> = vec![];
    let mut list = vec![];
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut found as *mut _ as isize));
        for m in found {
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
            if !GetMonitorInfoW(m, &mut info as *mut _ as *mut MONITORINFO).as_bool() {
                continue;
            }
            let mut mode = DEVMODEW { dmSize: size_of::<DEVMODEW>() as u16, ..Default::default() };
            let _ = EnumDisplaySettingsW(PCWSTR(info.szDevice.as_ptr()), ENUM_CURRENT_SETTINGS, &mut mode);
            let r = info.monitorInfo.rcMonitor;
            let screen = GetDC(None);
            let image = picture((r.right - r.left, r.bottom - r.top), |dc, x, y, w, h| {
                let _ = StretchBlt(dc, x, y, w, h, Some(screen), r.left, r.top, r.right - r.left, r.bottom - r.top, SRCCOPY);
            });
            ReleaseDC(None, screen);
            list.push(json!({
                "id": format!("monitor:{}", wide(&info.szDevice)), "screen": true, "primary": info.monitorInfo.dwFlags & 1 != 0, "name": "",
                "detail": format!("{}×{} · {}Hz", mode.dmPelsWidth, mode.dmPelsHeight, mode.dmDisplayFrequency), "image": image,
            }));
        }
    }
    list.sort_by_key(|v| v["primary"] != true);
    list
}

unsafe fn window(h: HWND) -> Option<Value> {
    unsafe {
        if !IsWindowVisible(h).as_bool() || IsIconic(h).as_bool() || GetWindow(h, GW_OWNER).is_ok_and(|o| !o.is_invalid()) {
            return None;
        }
        let mut pid = 0;
        GetWindowThreadProcessId(h, Some(&mut pid));
        let mut cloaked = 0u32;
        let _ = DwmGetWindowAttribute(h, DWMWA_CLOAKED, &mut cloaked as *mut _ as _, 4);
        let style = GetWindowLongW(h, GWL_EXSTYLE) as u32;
        if pid == GetCurrentProcessId() || cloaked != 0 || style & (WS_EX_TOOLWINDOW.0 | WS_EX_NOACTIVATE.0) != 0 {
            return None;
        }
        let mut text = [0u16; 200];
        let n = GetWindowTextW(h, &mut text);
        let mut class = [0u16; 64];
        GetClassNameW(h, &mut class);
        if n == 0 || wide(&class) == "Progman" {
            return None;
        }
        let mut r = RECT::default();
        GetWindowRect(h, &mut r).ok()?;
        let size = (r.right - r.left, r.bottom - r.top);
        if size.0 < 80 || size.1 < 60 {
            return None;
        }
        let screen = GetDC(None);
        let (dc, bmp) = (CreateCompatibleDC(Some(screen)), CreateCompatibleBitmap(screen, size.0, size.1));
        let old = SelectObject(dc, bmp.into());
        // A hung program would freeze the list: skip its picture. (2 = include hardware-rendered content)
        if !IsHungAppWindow(h).as_bool() {
            let _ = PrintWindow(h, dc, PRINT_WINDOW_FLAGS(2));
        }
        let image = picture(size, |to, x, y, w, hh| {
            let _ = StretchBlt(to, x, y, w, hh, Some(dc), 0, 0, size.0, size.1, SRCCOPY);
        });
        SelectObject(dc, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(dc);
        ReleaseDC(None, screen);
        Some(json!({ "id": format!("window:{}", h.0 as isize), "screen": false, "primary": false, "name": wide(&text), "detail": "", "image": image }))
    }
}

/// Runs `draw` on a small bitmap and returns it as a data URL.
fn picture(size: (i32, i32), draw: impl FnOnce(HDC, i32, i32, i32, i32)) -> String {
    let scale = (W as f64 / size.0 as f64).min(H as f64 / size.1 as f64).min(1.0);
    let (w, h) = ((size.0 as f64 * scale) as i32, (size.1 as f64 * scale) as i32);
    unsafe {
        let header = BITMAPINFOHEADER { biSize: 40, biWidth: W, biHeight: -H, biPlanes: 1, biBitCount: 24, ..Default::default() };
        let info = BITMAPINFO { bmiHeader: header, ..Default::default() };
        let mut bits = std::ptr::null_mut();
        let dc = CreateCompatibleDC(None);
        let Ok(bmp) = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0) else { return String::new() };
        let old = SelectObject(dc, bmp.into());
        SetStretchBltMode(dc, HALFTONE);
        draw(dc, (W - w) / 2, (H - h) / 2, w, h);
        let _ = GdiFlush();
        let bytes = (W * 3) as usize * H as usize; // 400 * 3 is already a multiple of 4
        let mut file = b"BM".to_vec();
        for v in [54 + bytes as u32, 0, 54] {
            file.extend(v.to_le_bytes());
        }
        file.extend(std::slice::from_raw_parts(&header as *const _ as *const u8, 40));
        file.extend(std::slice::from_raw_parts(bits as *const u8, bytes));
        SelectObject(dc, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(dc);
        format!("data:image/bmp;base64,{}", base64::engine::general_purpose::STANDARD.encode(file))
    }
}
