//! Direct3D 11 device shared by capture, scaling, encoding, decoding and presenting.
use anyhow::{Context, Result};
use std::mem::ManuallyDrop;
use windows::Win32::Foundation::{HMODULE, LUID, RECT};
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Media::MediaFoundation::*;
use windows::core::Interface;

/// The device is created with multithread protection, so its interfaces may move between threads.
pub struct Shared<T>(pub T);
unsafe impl<T> Send for Shared<T> {}
unsafe impl<T> Sync for Shared<T> {}

#[derive(Clone)]
pub struct Gpu {
    pub device: ID3D11Device,
    pub ctx: ID3D11DeviceContext,
    pub video: ID3D11VideoDevice,
    pub vctx: ID3D11VideoContext1,
    pub manager: IMFDXGIDeviceManager,
    pub luid: LUID,
}
unsafe impl Send for Gpu {}
unsafe impl Sync for Gpu {}

pub fn factory() -> Result<IDXGIFactory2> {
    Ok(unsafe { CreateDXGIFactory1()? })
}

impl Gpu {
    pub fn new(adapter: Option<&IDXGIAdapter1>) -> Result<Gpu> {
        unsafe {
            MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET)?;
            let (mut device, mut ctx) = (None, None);
            let driver = if adapter.is_some() { D3D_DRIVER_TYPE_UNKNOWN } else { D3D_DRIVER_TYPE_HARDWARE };
            D3D11CreateDevice(
                adapter.map(|a| a.cast::<IDXGIAdapter>()).transpose()?.as_ref(),
                driver,
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                Some(&[D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0]),
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut ctx),
            )
            .context("no usable graphics device")?;
            let (device, ctx): (ID3D11Device, ID3D11DeviceContext) = (device.unwrap(), ctx.unwrap());
            let _ = device.cast::<ID3D11Multithread>()?.SetMultithreadProtected(true);
            let dxgi: IDXGIDevice = device.cast()?;
            // Keep sharing smooth while a game saturates the GPU. Best effort.
            let _ = dxgi.SetGPUThreadPriority(7);
            if let Ok(d1) = device.cast::<IDXGIDevice1>() {
                let _ = d1.SetMaximumFrameLatency(1);
            }
            let luid = dxgi.GetAdapter()?.GetDesc()?.AdapterLuid;
            let (mut token, mut manager) = (0, None);
            MFCreateDXGIDeviceManager(&mut token, &mut manager)?;
            let manager = manager.unwrap();
            manager.ResetDevice(&device, token)?;
            Ok(Gpu { video: device.cast()?, vctx: ctx.cast()?, device, ctx, manager, luid })
        }
    }

    pub fn texture(&self, w: u32, h: u32, format: DXGI_FORMAT, bind: D3D11_BIND_FLAG) -> Result<ID3D11Texture2D> {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_DEFAULT,
            BindFlags: bind.0 as u32,
            ..Default::default()
        };
        let mut out = None;
        unsafe { self.device.CreateTexture2D(&desc, None, Some(&mut out))? };
        Ok(out.unwrap())
    }

    pub fn staging(&self, w: u32, h: u32, format: DXGI_FORMAT) -> Result<ID3D11Texture2D> {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: format,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            Usage: D3D11_USAGE_STAGING,
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            ..Default::default()
        };
        let mut out = None;
        unsafe { self.device.CreateTexture2D(&desc, None, Some(&mut out))? };
        Ok(out.unwrap())
    }
}

pub fn size_of(texture: &ID3D11Texture2D) -> (u32, u32) {
    let mut d = D3D11_TEXTURE2D_DESC::default();
    unsafe { texture.GetDesc(&mut d) };
    (d.Width, d.Height)
}

/// Largest rectangle with the source's aspect ratio centred inside the target.
pub fn fit(sw: u32, sh: u32, dw: u32, dh: u32) -> RECT {
    let scale = (dw as f64 / sw as f64).min(dh as f64 / sh as f64);
    let (w, h) = (((sw as f64 * scale).round() as i32) & !1, ((sh as f64 * scale).round() as i32) & !1);
    let (x, y) = (((dw as i32 - w) / 2) & !1, ((dh as i32 - h) / 2) & !1);
    RECT { left: x, top: y, right: x + w.max(2), bottom: y + h.max(2) }
}

/// Fixed-function scaling and colour conversion (BGRA <-> NV12, BT.709).
pub struct Scaler {
    gpu: Gpu,
    enumerator: ID3D11VideoProcessorEnumerator,
    processor: ID3D11VideoProcessor,
    pub input: (u32, u32),
    pub output: (u32, u32),
}

impl Scaler {
    pub fn new(gpu: &Gpu, input: (u32, u32), output: (u32, u32), to_video: bool) -> Result<Scaler> {
        unsafe {
            let rate = DXGI_RATIONAL { Numerator: 60, Denominator: 1 };
            let desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                InputFrameRate: rate,
                InputWidth: input.0,
                InputHeight: input.1,
                OutputFrameRate: rate,
                OutputWidth: output.0,
                OutputHeight: output.1,
                Usage: D3D11_VIDEO_USAGE_OPTIMAL_QUALITY,
            };
            let enumerator = gpu.video.CreateVideoProcessorEnumerator(&desc)?;
            let processor = gpu.video.CreateVideoProcessor(&enumerator, 0)?;
            let (rgb, yuv) = (DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709, DXGI_COLOR_SPACE_YCBCR_STUDIO_G22_LEFT_P709);
            gpu.vctx.VideoProcessorSetStreamColorSpace1(&processor, 0, if to_video { rgb } else { yuv });
            gpu.vctx.VideoProcessorSetOutputColorSpace1(&processor, if to_video { yuv } else { rgb });
            gpu.vctx.VideoProcessorSetStreamAutoProcessingMode(&processor, 0, false);
            Ok(Scaler { gpu: gpu.clone(), enumerator, processor, input, output })
        }
    }

    /// The input is a picture of a screen, not a video.
    pub fn from_rgb(&self) {
        unsafe { self.gpu.vctx.VideoProcessorSetStreamColorSpace1(&self.processor, 0, DXGI_COLOR_SPACE_RGB_FULL_G22_NONE_P709) };
    }

    /// Scales `source` (visible size `self.input`) into `target`, letterboxed.
    pub fn run(&self, source: &ID3D11Texture2D, slice: u32, target: &ID3D11Texture2D) -> Result<()> {
        self.run_part(source, slice, target, RECT { left: 0, top: 0, right: self.input.0 as i32, bottom: self.input.1 as i32 })
    }
    /// Only this part of the source, as large as the whole would be.
    pub fn run_part(&self, source: &ID3D11Texture2D, slice: u32, target: &ID3D11Texture2D, src: RECT) -> Result<()> {
        unsafe {
            let mut in_desc = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC { ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D, ..Default::default() };
            in_desc.Anonymous.Texture2D = D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: slice };
            let out_desc = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC { ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D, ..Default::default() };
            let (mut input, mut output) = (None, None);
            self.gpu.video.CreateVideoProcessorInputView(source, &self.enumerator, &in_desc, Some(&mut input))?;
            self.gpu.video.CreateVideoProcessorOutputView(target, &self.enumerator, &out_desc, Some(&mut output))?;
            let (sw, sh) = self.input;
            let dst = fit(sw, sh, self.output.0, self.output.1);
            self.gpu.vctx.VideoProcessorSetStreamSourceRect(&self.processor, 0, true, Some(&src));
            self.gpu.vctx.VideoProcessorSetStreamDestRect(&self.processor, 0, true, Some(&dst));
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM { Enable: true.into(), pInputSurface: ManuallyDrop::new(input), ..Default::default() };
            let done = self.gpu.vctx.VideoProcessorBlt(&self.processor, &output.unwrap(), 0, &[std::mem::take(&mut stream)]);
            done?;
            Ok(())
        }
    }
}
