//! Screen capture. Monitors use desktop duplication (no border, native refresh rate);
//! windows, and monitors duplication cannot handle, use Windows.Graphics.Capture.
use crate::gpu::{Gpu, factory};
use anyhow::{Context, Result, bail};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, sync_channel};
use std::time::{Duration, Instant};
use windows::Foundation::TypedEventHandler;
use windows::Graphics::Capture::*;
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::SizeInt32;
use windows::Win32::Foundation::{HWND, LPARAM, POINT, RECT};
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::Xps::{PRINT_WINDOW_FLAGS, PrintWindow};
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::System::WinRT::Direct3D11::*;
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::core::{BOOL, Interface, PCSTR, s};

#[derive(Clone, Debug, PartialEq)]
pub enum Source {
    /// GDI device name, e.g. `\\.\DISPLAY1`
    Monitor(String),
    Window(isize),
    #[cfg(feature = "testing")]
    Test(u32, u32),
}

pub enum Grab {
    New,
    Same,
    Closed,
}

pub struct Grabber {
    pub gpu: Gpu,
    pub size: (u32, u32),
    canvas: ID3D11Texture2D,
    kind: Kind,
}

enum Kind {
    Desktop(Box<Desktop>),
    Item(Item),
    Plain(Plain),
    #[cfg(feature = "testing")]
    Test(Test),
}

fn canvas(gpu: &Gpu, size: (u32, u32)) -> Result<ID3D11Texture2D> {
    gpu.texture(size.0, size.1, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE)
}

pub fn wide(text: &[u16]) -> String {
    String::from_utf16_lossy(&text[..text.iter().position(|c| *c == 0).unwrap_or(text.len())])
}

fn find_output(name: &str) -> Result<(IDXGIAdapter1, IDXGIOutput1, DXGI_OUTPUT_DESC)> {
    unsafe {
        let f = factory()?;
        let mut a = 0;
        while let Ok(adapter) = f.EnumAdapters1(a) {
            let mut o = 0;
            while let Ok(output) = adapter.EnumOutputs(o) {
                let desc = output.GetDesc()?;
                if wide(&desc.DeviceName) == name {
                    return Ok((adapter, output.cast()?, desc));
                }
                o += 1;
            }
            a += 1;
        }
        bail!("display {name} is gone")
    }
}

impl Grabber {
    pub fn open(source: &Source) -> Result<Grabber> {
        match source {
            Source::Monitor(name) => {
                // Best way first. Laptops with two graphics cards, older Windows and virtual screens refuse some of them.
                let mut why = String::new();
                let note = |why: &mut String, way: &str, e: anyhow::Error| *why += &format!("{way}: {e:#}; ");
                let ways: String = way_for_tests();
                let found = find_output(name);
                if let Ok((adapter, output, desc)) = &found {
                    let upright = matches!(desc.Rotation, DXGI_MODE_ROTATION_IDENTITY | DXGI_MODE_ROTATION_UNSPECIFIED);
                    match Gpu::new(Some(adapter)) {
                        Ok(gpu) => {
                            if upright && ways.contains('d') {
                                match Desktop::open(&gpu, output, name).and_then(|d| Ok((canvas(&gpu, d.size)?, d))) {
                                    Ok((canvas, d)) => return Ok(Grabber { canvas, size: d.size, gpu, kind: Kind::Desktop(Box::new(d)) }),
                                    Err(e) => note(&mut why, "duplication", e),
                                }
                            }
                            if ways.contains('w') {
                                match monitor_item(desc.Monitor).and_then(|i| Self::from_item(gpu, i, None)) {
                                    Ok(g) => return Ok(g),
                                    Err(e) => note(&mut why, "capture", e),
                                }
                            }
                        }
                        Err(e) => note(&mut why, "graphics card", e),
                    }
                }
                let (monitor, area) = find_monitor(name).with_context(|| format!("display is gone; {why}"))?;
                let gpu = Gpu::new(None).with_context(|| why.clone())?;
                if ways.contains('w') {
                    match monitor_item(monitor).and_then(|i| Self::from_item(gpu.clone(), i, None)) {
                        Ok(g) => return Ok(g),
                        Err(e) => note(&mut why, "capture on the main card", e),
                    }
                }
                crate::log::line(&format!("plain capture, because {why}"));
                Self::plain(gpu, None, area).with_context(|| why.clone())
            }
            Source::Window(hwnd) => {
                let window = HWND(*hwnd as _);
                let gpu = Gpu::new(None)?;
                let ways: String = way_for_tests();
                match window_item(window).and_then(|i| if ways.contains('w') { Self::from_item(gpu.clone(), i, Some(window)) } else { bail!("off") }) {
                    Ok(g) => Ok(g),
                    Err(e) => {
                        crate::log::line(&format!("plain window capture, because {e:#}"));
                        let mut area = RECT::default();
                        unsafe { GetWindowRect(window, &mut area)? };
                        Self::plain(gpu, Some(window), area).with_context(|| format!("{e:#}"))
                    }
                }
            }
            #[cfg(feature = "testing")]
            Source::Test(w, h) => {
                let gpu = Gpu::new(None)?;
                Ok(Grabber { canvas: canvas(&gpu, (*w, *h))?, size: (*w, *h), kind: Kind::Test(Test::new(&gpu, *w, *h)?), gpu })
            }
        }
    }

    fn plain(gpu: Gpu, window: Option<HWND>, area: RECT) -> Result<Grabber> {
        let p = Plain::open(window, area)?;
        Ok(Grabber { canvas: canvas(&gpu, p.size)?, size: p.size, gpu, kind: Kind::Plain(p) })
    }

    fn from_item(gpu: Gpu, item: GraphicsCaptureItem, window: Option<HWND>) -> Result<Grabber> {
        let item = Item::open(&gpu, item, window)?;
        Ok(Grabber { canvas: canvas(&gpu, item.size)?, size: item.size, gpu, kind: Kind::Item(item) })
    }

    pub fn canvas(&self) -> &ID3D11Texture2D {
        &self.canvas
    }

    /// Waits up to `wait` for a changed picture and leaves it in `canvas()`.
    pub fn next(&mut self, wait: Duration) -> Result<Grab> {
        let size = match &mut self.kind {
            Kind::Desktop(d) => {
                if !d.next(&self.gpu, wait)? {
                    return Ok(Grab::Same);
                }
                d.size
            }
            Kind::Item(i) => {
                if i.closed.load(Ordering::Relaxed) {
                    return Ok(Grab::Closed);
                }
                if !i.next(&self.gpu, wait)? {
                    return Ok(Grab::Same);
                }
                i.size
            }
            Kind::Plain(p) => match p.next(wait)? {
                Grab::New => p.size,
                other => return Ok(other),
            },
            #[cfg(feature = "testing")]
            Kind::Test(_) => self.size,
        };
        if size != self.size {
            self.canvas = canvas(&self.gpu, size)?;
            self.size = size;
        }
        match &mut self.kind {
            Kind::Desktop(d) => d.compose(&self.gpu, &self.canvas)?,
            Kind::Plain(p) => unsafe { self.gpu.ctx.UpdateSubresource(&self.canvas, 0, None, p.last.as_ptr() as _, size.0 * 4, 0) },
            Kind::Item(i) => {
                let frame = i.latest.take().unwrap();
                let access: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
                let texture: ID3D11Texture2D = unsafe { access.GetInterface()? };
                let region = D3D11_BOX { left: 0, top: 0, front: 0, right: size.0, bottom: size.1, back: 1 };
                unsafe { self.gpu.ctx.CopySubresourceRegion(&self.canvas, 0, 0, 0, 0, &texture, 0, Some(&region)) };
                let _ = frame.Close();
            }
            #[cfg(feature = "testing")]
            Kind::Test(t) => t.draw(&self.gpu, &self.canvas, self.size),
        }
        Ok(Grab::New)
    }
}

fn way_for_tests() -> String {
    #[cfg(feature = "testing")]
    if let Ok(v) = std::env::var("CAPTURE") {
        return v;
    }
    "dw".into()
}

fn monitor_item(m: HMONITOR) -> Result<GraphicsCaptureItem> {
    let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
    Ok(unsafe { interop.CreateForMonitor(m)? })
}

fn find_monitor(name: &str) -> Result<(HMONITOR, RECT)> {
    unsafe extern "system" fn each(m: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
        unsafe { (*(list.0 as *mut Vec<HMONITOR>)).push(m) };
        true.into()
    }
    let mut all: Vec<HMONITOR> = vec![];
    unsafe {
        let _ = EnumDisplayMonitors(None, None, Some(each), LPARAM(&mut all as *mut _ as isize));
        for m in all {
            let mut info = MONITORINFOEXW::default();
            info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
            if GetMonitorInfoW(m, &mut info as *mut _ as *mut MONITORINFO).as_bool() && wide(&info.szDevice) == name {
                return Ok((m, info.monitorInfo.rcMonitor));
            }
        }
    }
    bail!("display {name} is gone")
}

// ---- Plain copying: slower, but every Windows computer can do it ----

struct Plain {
    window: Option<HWND>,
    area: RECT,
    size: (u32, u32),
    dc: HDC,
    bitmap: HBITMAP,
    bits: *mut u8,
    last: Vec<u8>,
}
// Used by the capture thread only.
unsafe impl Send for Plain {}

impl Plain {
    fn open(window: Option<HWND>, area: RECT) -> Result<Plain> {
        let size = ((area.right - area.left) as u32, (area.bottom - area.top) as u32);
        if size.0 < 2 || size.1 < 2 || size.0 > 16384 || size.1 > 16384 {
            bail!("nothing to capture");
        }
        unsafe {
            let header = BITMAPINFOHEADER { biSize: 40, biWidth: size.0 as i32, biHeight: -(size.1 as i32), biPlanes: 1, biBitCount: 32, ..Default::default() };
            let info = BITMAPINFO { bmiHeader: header, ..Default::default() };
            let mut bits = std::ptr::null_mut();
            let dc = CreateCompatibleDC(None);
            let bitmap = CreateDIBSection(Some(dc), &info, DIB_RGB_COLORS, &mut bits, None, 0)?;
            SelectObject(dc, bitmap.into());
            Ok(Plain { window, area, size, dc, bitmap, bits: bits as _, last: vec![] })
        }
    }

    fn next(&mut self, wait: Duration) -> Result<Grab> {
        unsafe {
            if let Some(w) = self.window {
                if !IsWindow(Some(w)).as_bool() {
                    return Ok(Grab::Closed);
                }
                let mut area = RECT::default();
                GetWindowRect(w, &mut area)?;
                if IsIconic(w).as_bool() || IsHungAppWindow(w).as_bool() {
                    std::thread::sleep(wait);
                    return Ok(Grab::Same);
                }
                if (area.right - area.left, area.bottom - area.top) != (self.area.right - self.area.left, self.area.bottom - self.area.top) {
                    *self = Plain::open(self.window, area)?;
                }
                let _ = PrintWindow(w, self.dc, PRINT_WINDOW_FLAGS(2)); // 2: include what the graphics card drew
            } else {
                let screen = GetDC(None);
                let done = BitBlt(self.dc, 0, 0, self.size.0 as i32, self.size.1 as i32, Some(screen), self.area.left, self.area.top, SRCCOPY | CAPTUREBLT);
                ReleaseDC(None, screen);
                if done.is_err() {
                    std::thread::sleep(wait); // the lock screen or a UAC prompt
                    return Ok(Grab::Same);
                }
                let mut c = CURSORINFO { cbSize: size_of::<CURSORINFO>() as u32, ..Default::default() };
                let mut icon = ICONINFO::default();
                if GetCursorInfo(&mut c).is_ok() && c.flags == CURSOR_SHOWING && GetIconInfo(HICON(c.hCursor.0), &mut icon).is_ok() {
                    let (x, y) = (c.ptScreenPos.x - self.area.left - icon.xHotspot as i32, c.ptScreenPos.y - self.area.top - icon.yHotspot as i32);
                    let _ = DrawIconEx(self.dc, x, y, HICON(c.hCursor.0), 0, 0, 0, None, DI_NORMAL);
                    let _ = DeleteObject(icon.hbmMask.into());
                    let _ = DeleteObject(icon.hbmColor.into());
                }
            }
            let _ = GdiFlush();
            let now = std::slice::from_raw_parts(self.bits, (self.size.0 * self.size.1 * 4) as usize);
            if self.last == now {
                std::thread::sleep(wait.min(Duration::from_millis(4)));
                return Ok(Grab::Same);
            }
            self.last.clear();
            self.last.extend_from_slice(now);
            Ok(Grab::New)
        }
    }
}

impl Drop for Plain {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteDC(self.dc);
            let _ = DeleteObject(self.bitmap.into());
        }
    }
}

// ---- Desktop duplication ----

/// Capture sometimes goes silent without an error, for instance when a game switches to full screen.
/// That looks just like a still picture, so capture is reopened after a while, less and less often.
struct Quiet {
    since: Instant,
    patience: Duration,
}

impl Quiet {
    fn new() -> Quiet {
        Quiet { since: Instant::now(), patience: Duration::from_secs(2) }
    }
    fn changed(&mut self) {
        // The picture a reopened capture starts with is no sign of life.
        if self.since.elapsed() > Duration::from_millis(100) {
            *self = Quiet::new();
        }
    }
    fn suspicious(&mut self) -> bool {
        if self.since.elapsed() < self.patience {
            return false;
        }
        (self.since, self.patience) = (Instant::now(), (self.patience * 2).min(Duration::from_secs(30)));
        true
    }
}

struct Desktop {
    name: String,
    output: IDXGIOutput1,
    dup: Option<IDXGIOutputDuplication>,
    size: (u32, u32),
    clean: ID3D11Texture2D,
    painter: Painter,
    position: POINT,
    visible: bool,
    has_picture: bool,
    quiet: Quiet,
    lost: Option<Instant>,
}

impl Desktop {
    fn open(gpu: &Gpu, output: &IDXGIOutput1, name: &str) -> Result<Desktop> {
        let dup = unsafe { output.DuplicateOutput(&gpu.device)? };
        let mode = unsafe { dup.GetDesc() }.ModeDesc;
        let size = (mode.Width, mode.Height);
        Ok(Desktop {
            name: name.into(),
            output: output.clone(),
            dup: Some(dup),
            size,
            clean: canvas(gpu, size)?,
            painter: Painter::new(gpu)?,
            position: POINT::default(),
            visible: false,
            has_picture: false,
            quiet: Quiet::new(),
            lost: None,
        })
    }

    fn next(&mut self, gpu: &Gpu, wait: Duration) -> Result<bool> {
        unsafe {
            if self.quiet.suspicious() {
                self.dup = None;
            }
            let Some(dup) = &self.dup else {
                // Long gone: start over with a new graphics device.
                if self.lost.get_or_insert_with(Instant::now).elapsed() > Duration::from_secs(4) {
                    bail!("the screen cannot be captured");
                }
                // Lost to a resolution change, a UAC prompt, the lock screen or a full-screen switch.
                std::thread::sleep(wait.min(Duration::from_millis(100)));
                if let Ok(d) = self.output.DuplicateOutput(&gpu.device) {
                    let mode = d.GetDesc().ModeDesc;
                    if self.size != (mode.Width, mode.Height) {
                        self.size = (mode.Width, mode.Height);
                        self.clean = canvas(gpu, self.size)?;
                    }
                    (self.dup, self.lost) = (Some(d), None);
                } else if let Ok((_, o, _)) = find_output(&self.name) {
                    self.output = o;
                }
                return Ok(false);
            };
            let mut info = DXGI_OUTDUPL_FRAME_INFO::default();
            let mut resource = None;
            match dup.AcquireNextFrame(wait.as_millis() as u32, &mut info, &mut resource) {
                Ok(()) => {}
                Err(e) if e.code() == DXGI_ERROR_WAIT_TIMEOUT => return Ok(false),
                Err(_) => {
                    self.dup = None;
                    return Ok(false);
                }
            }
            let mut changed = false;
            if info.LastPresentTime != 0 || !self.has_picture {
                let texture: ID3D11Texture2D = resource.context("no picture")?.cast()?;
                gpu.ctx.CopyResource(&self.clean, &texture);
                self.has_picture = true;
                self.quiet.changed();
                changed = true;
            }
            if info.LastMouseUpdateTime != 0 {
                self.visible = info.PointerPosition.Visible.as_bool();
                self.position = info.PointerPosition.Position;
                changed = true;
            }
            if info.PointerShapeBufferSize > 0 {
                let mut shape = vec![0u8; info.PointerShapeBufferSize as usize];
                let (mut used, mut kind) = (0, DXGI_OUTDUPL_POINTER_SHAPE_INFO::default());
                if dup.GetFramePointerShape(shape.len() as u32, shape.as_mut_ptr() as _, &mut used, &mut kind).is_ok() {
                    self.painter.shape(gpu, &shape, &kind)?;
                    changed = true;
                }
            }
            let _ = dup.ReleaseFrame();
            Ok(changed)
        }
    }

    fn compose(&self, gpu: &Gpu, target: &ID3D11Texture2D) -> Result<()> {
        unsafe { gpu.ctx.CopyResource(target, &self.clean) };
        if self.visible { self.painter.draw(gpu, target, self.size, self.position) } else { Ok(()) }
    }
}

/// Draws the mouse pointer, which duplication delivers separately from the picture.
struct Painter {
    vs: ID3D11VertexShader,
    ps: ID3D11PixelShader,
    alpha: ID3D11BlendState,
    invert: ID3D11BlendState,
    layers: Vec<(ID3D11ShaderResourceView, bool)>,
    size: (u32, u32),
}

const SHADER: &str = "Texture2D t:register(t0); struct V{float4 p:SV_Position;float2 u:TEXCOORD;};
V vs(uint i:SV_VertexID){V o;o.u=float2(i&1,i>>1);o.p=float4(o.u.x*2-1,1-o.u.y*2,0,1);return o;}
float4 ps(V i):SV_Target{return t.Load(int3(i.u*float2(W,H),0));}";

fn compile(source: &str, entry: PCSTR, target: PCSTR) -> Result<Vec<u8>> {
    unsafe {
        let mut blob = None;
        D3DCompile(source.as_ptr() as _, source.len(), None, None, None, entry, target, 0, 0, &mut blob, None)?;
        let blob = blob.unwrap();
        Ok(std::slice::from_raw_parts(blob.GetBufferPointer() as *const u8, blob.GetBufferSize()).to_vec())
    }
}

impl Painter {
    fn new(gpu: &Gpu) -> Result<Painter> {
        let source = SHADER.replace("Texture2D t:register(t0);", "Texture2D t:register(t0); static float W,H;").replace(
            "return t.Load",
            "t.GetDimensions(W,H); return t.Load",
        );
        let (v, p) = (compile(&source, s!("vs"), s!("vs_4_0"))?, compile(&source, s!("ps"), s!("ps_4_0"))?);
        let (mut vs, mut ps, mut alpha, mut invert) = (None, None, None, None);
        let blend = |src, dst| {
            let mut d = D3D11_BLEND_DESC::default();
            d.RenderTarget[0] = D3D11_RENDER_TARGET_BLEND_DESC {
                BlendEnable: true.into(),
                SrcBlend: src,
                DestBlend: dst,
                BlendOp: D3D11_BLEND_OP_ADD,
                SrcBlendAlpha: D3D11_BLEND_ZERO,
                DestBlendAlpha: D3D11_BLEND_ONE,
                BlendOpAlpha: D3D11_BLEND_OP_ADD,
                RenderTargetWriteMask: 7,
            };
            d
        };
        unsafe {
            gpu.device.CreateVertexShader(&v, None, Some(&mut vs))?;
            gpu.device.CreatePixelShader(&p, None, Some(&mut ps))?;
            gpu.device.CreateBlendState(&blend(D3D11_BLEND_SRC_ALPHA, D3D11_BLEND_INV_SRC_ALPHA), Some(&mut alpha))?;
            gpu.device.CreateBlendState(&blend(D3D11_BLEND_INV_DEST_COLOR, D3D11_BLEND_INV_SRC_ALPHA), Some(&mut invert))?;
        }
        Ok(Painter { vs: vs.unwrap(), ps: ps.unwrap(), alpha: alpha.unwrap(), invert: invert.unwrap(), layers: vec![], size: (0, 0) })
    }

    fn shape(&mut self, gpu: &Gpu, data: &[u8], info: &DXGI_OUTDUPL_POINTER_SHAPE_INFO) -> Result<()> {
        let (normal, inverted, size) = split_shape(data, info);
        self.layers.clear();
        self.size = size;
        for (pixels, invert) in [(normal, false), (inverted, true)] {
            if pixels.iter().all(|p| p >> 24 == 0) {
                continue;
            }
            let desc = D3D11_TEXTURE2D_DESC {
                Width: size.0,
                Height: size.1,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_IMMUTABLE,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                ..Default::default()
            };
            let init = D3D11_SUBRESOURCE_DATA { pSysMem: pixels.as_ptr() as _, SysMemPitch: size.0 * 4, SysMemSlicePitch: 0 };
            let (mut texture, mut view) = (None, None);
            unsafe {
                gpu.device.CreateTexture2D(&desc, Some(&init), Some(&mut texture))?;
                gpu.device.CreateShaderResourceView(texture.as_ref().unwrap(), None, Some(&mut view))?;
            }
            self.layers.push((view.unwrap(), invert));
        }
        Ok(())
    }

    fn draw(&self, gpu: &Gpu, target: &ID3D11Texture2D, _screen: (u32, u32), at: POINT) -> Result<()> {
        if self.layers.is_empty() {
            return Ok(());
        }
        unsafe {
            let mut rtv = None;
            gpu.device.CreateRenderTargetView(target, None, Some(&mut rtv))?;
            let c = &gpu.ctx;
            c.OMSetRenderTargets(Some(&[rtv]), None);
            c.RSSetViewports(Some(&[D3D11_VIEWPORT {
                TopLeftX: at.x as f32,
                TopLeftY: at.y as f32,
                Width: self.size.0 as f32,
                Height: self.size.1 as f32,
                MinDepth: 0.0,
                MaxDepth: 1.0,
            }]));
            c.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLESTRIP);
            c.VSSetShader(&self.vs, None);
            c.PSSetShader(&self.ps, None);
            for (view, invert) in &self.layers {
                c.OMSetBlendState(if *invert { &self.invert } else { &self.alpha }, None, u32::MAX);
                c.PSSetShaderResources(0, Some(&[Some(view.clone())]));
                c.Draw(4, 0);
            }
            c.PSSetShaderResources(0, Some(&[None]));
            c.OMSetRenderTargets(None, None);
        }
        Ok(())
    }
}

/// Splits a pointer into ordinary pixels and pixels that invert what is beneath them (BGRA).
fn split_shape(data: &[u8], info: &DXGI_OUTDUPL_POINTER_SHAPE_INFO) -> (Vec<u32>, Vec<u32>, (u32, u32)) {
    const BLACK: u32 = 0xff00_0000;
    const WHITE: u32 = 0xffff_ffff;
    let (w, pitch) = (info.Width as usize, info.Pitch as usize);
    let mono = info.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_MONOCHROME.0 as u32;
    let h = if mono { info.Height as usize / 2 } else { info.Height as usize };
    let (mut normal, mut inverted) = (vec![0u32; w * h], vec![0u32; w * h]);
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if mono {
                let bit = |row: usize| data.get(row * pitch + x / 8).is_some_and(|b| b & (0x80 >> (x % 8)) != 0);
                match (bit(y), bit(y + h)) {
                    (false, false) => normal[i] = BLACK,
                    (false, true) => normal[i] = WHITE,
                    (true, false) => {}
                    (true, true) => inverted[i] = WHITE,
                }
                continue;
            }
            let o = y * pitch + x * 4;
            let Some(p) = data.get(o..o + 4) else { continue };
            let p = u32::from_le_bytes(p.try_into().unwrap());
            if info.Type == DXGI_OUTDUPL_POINTER_SHAPE_TYPE_COLOR.0 as u32 {
                normal[i] = p;
            } else if p >> 24 == 0 {
                normal[i] = p | BLACK;
            } else if p & 0x00ff_ffff != 0 {
                inverted[i] = WHITE;
            }
        }
    }
    (normal, inverted, (w as u32, h as u32))
}

// ---- Windows.Graphics.Capture ----

struct Item {
    window: Option<HWND>,
    quiet: Quiet,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    device: IDirect3DDevice,
    arrived: Receiver<()>,
    closed: Arc<AtomicBool>,
    size: (u32, u32),
    latest: Option<Direct3D11CaptureFrame>,
}
// Free-threaded pool: usable from any thread.
unsafe impl Send for Item {}

impl Item {
    fn open(gpu: &Gpu, item: GraphicsCaptureItem, window: Option<HWND>) -> Result<Item> {
        let device: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&gpu.device.cast::<IDXGIDevice>()?)?.cast()? };
        let size = item.Size()?;
        if size.Width < 2 || size.Height < 2 {
            bail!("window is minimised");
        }
        let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&device, DirectXPixelFormat::B8G8R8A8UIntNormalized, 2, size)?;
        let (tx, arrived) = sync_channel(1);
        pool.FrameArrived(&TypedEventHandler::new(move |_, _| {
            let _ = tx.try_send(());
            Ok(())
        }))?;
        let closed = Arc::new(AtomicBool::new(false));
        let flag = closed.clone();
        item.Closed(&TypedEventHandler::new(move |_, _| {
            flag.store(true, Ordering::Relaxed);
            Ok(())
        }))?;
        let session = pool.CreateCaptureSession(&item)?;
        let _ = session.SetIsBorderRequired(false); // Windows 11 only
        session.StartCapture()?;
        Ok(Item { window, quiet: Quiet::new(), pool, session, device, arrived, closed, size: (size.Width as u32, size.Height as u32), latest: None })
    }

    fn next(&mut self, gpu: &Gpu, wait: Duration) -> Result<bool> {
        if self.arrived.recv_timeout(wait).is_err() {
            if let Some(w) = self.window
                && fills_screen(w)
                && self.quiet.suspicious()
                && let Ok(item) = window_item(w)
                && let Ok(mut new) = Item::open(gpu, item, self.window)
            {
                (new.quiet.patience, new.size) = (self.quiet.patience, new.size);
                *self = new;
            }
            return Ok(false);
        }
        self.quiet.changed();
        while let Ok(frame) = self.pool.TryGetNextFrame() {
            if let Some(old) = self.latest.replace(frame) {
                let _ = old.Close();
            }
        }
        let Some(frame) = &self.latest else { return Ok(false) };
        let now = frame.ContentSize()?;
        if (now.Width as u32, now.Height as u32) != self.size && now.Width > 1 && now.Height > 1 {
            // This frame was cut to the old size: resize the pool and wait for a whole one.
            let _ = self.latest.take().unwrap().Close();
            self.pool.Recreate(
                &self.device,
                DirectXPixelFormat::B8G8R8A8UIntNormalized,
                2,
                SizeInt32 { Width: now.Width, Height: now.Height },
            )?;
            self.size = (now.Width as u32, now.Height as u32);
            return Ok(false);
        }
        Ok(true)
    }
}

fn window_item(window: HWND) -> Result<GraphicsCaptureItem> {
    let interop = windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()?;
    Ok(unsafe { interop.CreateForWindow(window)? })
}

fn fills_screen(window: HWND) -> bool {
    use windows::Win32::Graphics::Gdi::*;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsIconic};
    unsafe {
        let mut r = Default::default();
        let mut m = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        !IsIconic(window).as_bool()
            && GetWindowRect(window, &mut r).is_ok()
            && GetMonitorInfoW(MonitorFromWindow(window, MONITOR_DEFAULTTONEAREST), &mut m).as_bool()
            && r.left <= m.rcMonitor.left && r.top <= m.rcMonitor.top && r.right >= m.rcMonitor.right && r.bottom >= m.rcMonitor.bottom
    }
}

impl Drop for Item {
    fn drop(&mut self) {
        let _ = self.session.Close();
        let _ = self.pool.Close();
    }
}

// ---- Synthetic high-motion screen for tests ----

#[cfg(feature = "testing")]
struct Test {
    sheet: ID3D11Texture2D,
    n: u32,
}

#[cfg(feature = "testing")]
impl Test {
    fn new(gpu: &Gpu, w: u32, h: u32) -> Result<Test> {
        // Dense coloured glyph-like blocks: about as hard to compress as scrolling code.
        let (sw, sh) = (w + 512, h + 512);
        let mut px = vec![0xff11_1111u32; (sw * sh) as usize];
        let mut seed = 7u32;
        for gy in 0..sh / 22 {
            let hue = [0xffe0_b060u32, 0xff60_d0a0, 0xff70_90f0, 0xffd0_70c0][(gy % 4) as usize];
            for gx in 0..sw / 11 {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                let glyph = seed >> 7;
                if glyph % 6 == 0 {
                    continue;
                }
                for y in 0..14 {
                    for x in 0..8 {
                        if (glyph >> ((y / 3 * 4 + x / 2) % 20)) & 1 == 1 {
                            px[((gy * 22 + y + 4) * sw + gx * 11 + x) as usize] = hue;
                        }
                    }
                }
            }
        }
        let sheet = gpu.texture(sw, sh, DXGI_FORMAT_B8G8R8A8_UNORM, D3D11_BIND_SHADER_RESOURCE)?;
        unsafe { gpu.ctx.UpdateSubresource(&sheet, 0, None, px.as_ptr() as _, sw * 4, 0) };
        Ok(Test { sheet, n: 0 })
    }
    fn draw(&mut self, gpu: &Gpu, target: &ID3D11Texture2D, size: (u32, u32)) {
        self.n += 1;
        // BURST=1: two seconds still, two of fast movement, one where everything changes 10 times a second.
        let (x, y) = match self.n % 300 {
            _ if std::env::var("BURST").is_err() => ((self.n * 6) % 506, (self.n * 3) % 506),
            _ if self.n < 720 && std::env::var("QUIET").is_ok() => (5, 5),
            0..120 => (5, 5),
            i @ 120..240 => ((i * 47) % 506, (i * 29) % 506),
            i => ((i / 6 * 211) % 506, (i / 6 * 173) % 506),
        };
        let stamp = stamp_now();
        let bar: Vec<u32> = (0..40 * 960).map(|i| if (stamp >> ((i % 960) / 40)) & 1 == 1 { u32::MAX } else { 0xff00_0000 }).collect();
        unsafe {
            let from = D3D11_BOX { left: x, top: y, front: 0, right: x + size.0, bottom: y + size.1, back: 1 };
            gpu.ctx.CopySubresourceRegion(target, 0, 0, 0, 0, &self.sheet, 0, Some(&from));
            let to = D3D11_BOX { left: 0, top: 0, front: 0, right: 960, bottom: 40, back: 1 };
            gpu.ctx.UpdateSubresource(target, 0, Some(&to), bar.as_ptr() as _, 960 * 4, 0);
        }
    }
}

/// Milliseconds since the epoch, as drawn by the test screen (24 bits).
pub fn stamp_now() -> u32 {
    (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis() & 0xff_ffff) as u32
}

/// Evenly spaced frame slots at the target rate, whatever the screen's own refresh rate is.
pub struct Pace {
    period: Duration,
    next: Instant,
}
impl Pace {
    pub fn new(fps: u32) -> Pace {
        Pace { period: Duration::from_secs_f64(1.0 / fps as f64), next: Instant::now() }
    }
    pub fn wait(&mut self) {
        let now = Instant::now();
        if self.next > now {
            std::thread::sleep(self.next - now);
        }
        self.next = (self.next + self.period).max(now);
    }
}
