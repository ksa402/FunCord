//! The video surface: a native child window over the web interface, fed straight from the graphics card.
use crate::Ui;
use crate::gpu::{Gpu, Scaler};
use crate::viewer::Presenter;
use anyhow::Result;
use serde_json::json;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use std::sync::atomic::{AtomicBool, Ordering::Relaxed};
use windows::Win32::Foundation::*;
use windows::Win32::Graphics::Direct3D11::ID3D11Texture2D;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::core::{Interface, w};

static UI: OnceLock<Ui> = OnceLock::new();
/// The drawing thread tells the window how large the shared picture is. The page then gives the window the same shape,
/// so that nothing is ever stretched out of proportion, not even while it moves.
const SHAPE: u32 = WM_APP + 1;
static HIDE_CURSOR: AtomicBool = AtomicBool::new(false);

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
    static LAST: std::sync::atomic::AtomicIsize = std::sync::atomic::AtomicIsize::new(-1);
    unsafe {
        match msg {
            // Windows repeats this message without movement when windows change beneath the pointer: only the place on the screen tells.
            WM_MOUSEMOVE if { let at = GetMessagePos() as isize; LAST.swap(at, Relaxed) != at } => {
                UI.get().inspect(|ui| ui("video-mouse", json!(GetWindowLongPtrW(hwnd, GWLP_USERDATA))));
                LRESULT(0)
            }
            WM_RBUTTONUP => {
                let at = ((l.0 & 0xffff) as i16, (l.0 >> 16 & 0xffff) as i16);
                UI.get().inspect(|ui| ui("video-menu", json!([GetWindowLongPtrW(hwnd, GWLP_USERDATA), at.0, at.1])));
                LRESULT(0)
            }
            WM_LBUTTONDOWN => {
                UI.get().inspect(|ui| ui("video-click", json!(GetWindowLongPtrW(hwnd, GWLP_USERDATA))));
                LRESULT(0)
            }
            WM_LBUTTONDBLCLK => {
                UI.get().inspect(|ui| ui("video-dblclick", json!(GetWindowLongPtrW(hwnd, GWLP_USERDATA))));
                LRESULT(0)
            }
            WM_SETCURSOR if HIDE_CURSOR.load(Relaxed) => {
                SetCursor(None);
                LRESULT(1)
            }
            SHAPE => {
                UI.get().inspect(|ui| ui("video-shape", json!([GetWindowLongPtrW(hwnd, GWLP_USERDATA), w.0, l.0])));
                LRESULT(0)
            }
            WM_ERASEBKGND => LRESULT(1),
            _ => DefWindowProcW(hwnd, msg, w, l),
        }
    }
}

/// Left, top, width, height, corner radius: physical pixels inside the window.
#[derive(Clone, Copy, serde::Deserialize)]
pub struct Place(pub i32, pub i32, pub i32, pub i32, pub i32);

/// Handle to the surface. Create and use from the main thread.
#[derive(Clone, Copy)]
pub struct Surface(isize);

impl Surface {
    /// `key` tells clicks on one surface from clicks on another.
    pub fn create(parent: isize, key: isize, ui: Ui) -> Result<Surface> {
        let _ = UI.set(ui);
        unsafe {
            let instance = GetModuleHandleW(None)?;
            let class = WNDCLASSW {
                style: CS_DBLCLKS,
                lpfnWndProc: Some(proc),
                hInstance: instance.into(),
                hCursor: LoadCursorW(None, IDC_ARROW)?,
                lpszClassName: w!("FunCordVideo"),
                ..Default::default()
            };
            RegisterClassW(&class);
            let style = WS_CHILD | WS_CLIPSIBLINGS;
            let hwnd = CreateWindowExW(WINDOW_EX_STYLE(0), w!("FunCordVideo"), None, style, 0, 0, 16, 16, Some(HWND(parent as _)), None, Some(instance.into()), None)?;
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, key);
            Ok(Surface(hwnd.0 as isize))
        }
    }
    fn hwnd(self) -> HWND {
        HWND(self.0 as _)
    }
    /// Fills the parent below `top`, leaving `bar` pixels at the bottom for the web controls underneath.
    pub fn layout(self, visible: bool, top: i32, bar: i32) {
        unsafe {
            HIDE_CURSOR.store(visible && bar == 0, Relaxed);
            if !visible {
                let _ = ShowWindow(self.hwnd(), SW_HIDE);
                return;
            }
            let mut r = RECT::default();
            let Ok(parent) = GetParent(self.hwnd()) else { return };
            let _ = GetClientRect(parent, &mut r);
            // A region instead of a smaller window: the picture must not jump when the bar appears.
            let region = CreateRectRgn(0, 0, r.right, (r.bottom - top - bar).max(1));
            SetWindowRgn(self.hwnd(), Some(region), true);
            let _ = SetWindowPos(self.hwnd(), Some(HWND_TOP), 0, top, r.right, (r.bottom - top).max(1), SWP_NOACTIVATE | SWP_SHOWWINDOW);
        }
    }

    /// Shows the surface at this place inside the parent, or hides it. The page beneath shows through `holes`.
    /// The last number of each place is how round its corners are.
    pub fn place(self, at: Option<Place>, holes: &[Place], hide_cursor: bool) {
        unsafe {
            HIDE_CURSOR.store(hide_cursor, Relaxed);
            let _ = match at {
                Some(Place(x, y, w, h, round)) => {
                    let shape = |x: i32, y: i32, w: i32, h: i32, r: i32| if r > 0 { CreateRoundRectRgn(x, y, x + w + 1, y + h + 1, r * 2, r * 2) } else { CreateRectRgn(x, y, x + w, y + h) };
                    let region = shape(0, 0, w, h, round);
                    for Place(hx, hy, hw, hh, hr) in holes {
                        let hole = shape(hx - x, hy - y, *hw, *hh, *hr);
                        CombineRgn(Some(region), Some(region), Some(hole), RGN_DIFF);
                        let _ = DeleteObject(hole.into());
                    }
                    SetWindowRgn(self.hwnd(), Some(region), true);
                    SetWindowPos(self.hwnd(), Some(HWND_TOP), x, y, w.max(1), h.max(1), SWP_NOACTIVATE | SWP_SHOWWINDOW)
                }
                None => ShowWindow(self.hwnd(), SW_HIDE).ok(),
            };
        }
    }
    pub fn destroy(self) {
        let _ = unsafe { DestroyWindow(self.hwnd()) };
    }

    pub fn presenter(self) -> Presenter {
        let mut screen: Option<Screen> = None;
        Box::new(move |gpu, picture| {
            let Some(picture) = picture else {
                screen = None;
                return Ok(());
            };
            let mut r = RECT::default();
            unsafe { GetClientRect(self.hwnd(), &mut r)? };
            let size = (r.right as u32, r.bottom as u32);
            if size.0 < 32 || size.1 < 32 {
                return Ok(());
            }
            if screen.is_none() {
                screen = Some(Screen::new(gpu, self.hwnd(), size)?);
            }
            let result = screen.as_mut().unwrap().draw(gpu, (&picture.texture, picture.slice, picture.size), size, false);
            if result.is_err() {
                screen = None;
            }
            result
        })
    }

    /// Shows what this computer itself shares. `screen_name` is the shared screen, if it is a screen.
    pub fn mirror(self, screen_name: Option<String>) -> Mirror {
        Mirror { surface: self, screen_name, screen: None, last: Instant::now() - Duration::from_secs(1), waiting: true }
    }
}

pub struct Mirror {
    surface: Surface,
    screen_name: Option<String>,
    screen: Option<Screen>,
    last: Instant,
    waiting: bool,
}

impl Mirror {
    /// Whether anyone could see it now.
    pub fn visible(&self) -> bool {
        unsafe { IsWindowVisible(self.surface.hwnd()).as_bool() && !IsIconic(GetAncestor(self.surface.hwnd(), GA_ROOT)).as_bool() }
    }
    /// Shown on the very screen that is shared, every picture of it changes that screen again.
    fn sees_itself(&self) -> bool {
        let Some(name) = &self.screen_name else { return false };
        let mut info = MONITORINFOEXW::default();
        info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
        unsafe { GetMonitorInfoW(MonitorFromWindow(self.surface.hwnd(), MONITOR_DEFAULTTONEAREST), &mut info as *mut _ as *mut MONITORINFO).as_bool() && crate::capture::wide(&info.szDevice) == *name }
    }
    pub fn reset(&mut self) {
        (self.screen, self.waiting) = (None, true);
    }
    /// `new`: the picture changed since the last call. 30 a second are enough here, and leave the graphics card to the real stream.
    pub fn draw(&mut self, gpu: &Gpu, texture: &ID3D11Texture2D, picture: (u32, u32), new: bool) {
        self.waiting |= new;
        if !self.waiting || self.last.elapsed() < Duration::from_millis(30) || !self.visible() || (self.last.elapsed() < Duration::from_millis(250) && self.sees_itself()) {
            return;
        }
        (self.waiting, self.last) = (false, Instant::now());
        let mut r = RECT::default();
        let _ = unsafe { GetClientRect(self.surface.hwnd(), &mut r) };
        let size = (r.right as u32, r.bottom as u32);
        if size.0 < 32 || size.1 < 32 {
            self.waiting = true;
            return;
        }
        if self.screen.is_none() {
            self.screen = Screen::new(gpu, self.surface.hwnd(), size).inspect_err(|e| crate::log::line(&format!("own picture: {e:#}"))).ok();
        }
        if let Some(s) = &mut self.screen
            && s.draw(gpu, (texture, 0, picture), size, true).is_err()
        {
            self.reset();
        }
    }
}

struct Screen {
    chain: IDXGISwapChain1,
    size: (u32, u32),
    /// A size asked for, and since when. While the window grows or moves, Windows stretches the picture.
    next: ((u32, u32), Instant),
    hwnd: isize,
    /// The picture's own size, as last told to the page.
    told: (u32, u32),
    scaler: Option<Scaler>,
}

impl Screen {
    fn new(gpu: &Gpu, hwnd: HWND, size: (u32, u32)) -> Result<Screen> {
        unsafe {
            let desc = DXGI_SWAP_CHAIN_DESC1 {
                Width: size.0,
                Height: size.1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                BufferCount: 3,
                SwapEffect: DXGI_SWAP_EFFECT_FLIP_DISCARD,
                AlphaMode: DXGI_ALPHA_MODE_IGNORE,
                ..Default::default()
            };
            let factory: IDXGIFactory2 = gpu.device.cast::<IDXGIDevice>()?.GetAdapter()?.GetParent()?;
            let chain = factory.CreateSwapChainForHwnd(&gpu.device, hwnd, &desc, None, None)?;
            factory.MakeWindowAssociation(hwnd, DXGI_MWA_NO_ALT_ENTER)?;
            Ok(Screen { chain, size, next: (size, Instant::now()), hwnd: hwnd.0 as isize, told: (0, 0), scaler: None })
        }
    }
    fn draw(&mut self, gpu: &Gpu, (texture, slice, input): (&ID3D11Texture2D, u32, (u32, u32)), size: (u32, u32), rgb: bool) -> Result<()> {
        unsafe {
            if self.told != input {
                self.told = input;
                let _ = PostMessageW(Some(HWND(self.hwnd as _)), SHAPE, WPARAM(input.0 as usize), LPARAM(input.1 as isize));
            }
            if self.next.0 != size {
                self.next = (size, Instant::now());
            }
            let size = if self.next.1.elapsed() < Duration::from_millis(70) { self.size } else { size };
            if self.size != size {
                self.scaler = None;
                self.chain.ResizeBuffers(0, size.0, size.1, DXGI_FORMAT_UNKNOWN, DXGI_SWAP_CHAIN_FLAG(0))?;
                self.size = size;
            }
            if self.scaler.as_ref().is_none_or(|s| s.input != input) {
                let s = Scaler::new(gpu, input, size, false)?;
                if rgb {
                    s.from_rgb();
                }
                self.scaler = Some(s);
            }
            let back: ID3D11Texture2D = self.chain.GetBuffer(0)?;
            self.scaler.as_ref().unwrap().run(texture, slice, &back)?;
            // No waiting: the newest picture is shown at the next refresh, without tearing.
            self.chain.Present(0, DXGI_PRESENT(0)).ok()?;
            Ok(())
        }
    }
}
