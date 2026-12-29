//! H.264 encoding on the graphics card through Media Foundation (NVIDIA, AMD and Intel),
//! with Microsoft's software encoder as a fallback.
use crate::gpu::{Gpu, Shared, size_of};
use anyhow::{Context, Result, bail};
use std::mem::ManuallyDrop;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::mpsc::{Receiver, Sender, channel};
use std::time::{Duration, Instant};
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::*;
use windows::Win32::System::Variant::*;
use windows::core::{GUID, Interface};

pub struct Encoded {
    pub data: Arc<[u8]>,
    pub key: bool,
    pub captured: Instant,
}

enum Msg {
    Event(i32),
    Frame(Shared<ID3D11Texture2D>, Instant),
    Bitrate(u32),
    Key,
    Stop,
}

pub struct Encoder {
    tx: Sender<Msg>,
    thread: Option<std::thread::JoinHandle<()>>,
    pub name: String,
    pub hardware: bool,
    /// Pictures skipped because the encoder was still busy.
    pub missed: Arc<AtomicU64>,
}

#[derive(Clone, Copy)]
pub struct Settings {
    pub size: (u32, u32),
    pub fps: u32,
    pub bitrate: u32,
    pub force_software: bool,
    /// About 1 dB less clear, but five times quicker.
    pub fast: bool,
    /// No picture may take long to send: sudden changes blur for a moment instead.
    pub prompt: bool,
}

impl Encoder {
    pub fn new(gpu: &Gpu, s: Settings, mut sink: impl FnMut(Encoded) + Send + 'static) -> Result<Encoder> {
        let (tx, rx) = channel();
        let (ready_tx, ready_rx) = channel();
        let missed = Arc::new(AtomicU64::new(0));
        let skipped = missed.clone();
        let (gpu, events) = (gpu.clone(), tx.clone());
        let thread = std::thread::Builder::new().name("encode".into()).spawn(move || {
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            let opened = if s.force_software { Err(anyhow::anyhow!("software requested")) } else { Mft::open(&gpu, s, true) };
            let mut mft = match opened.or_else(|e| {
                crate::log::line(&format!("no encoder on the graphics card: {e:#}"));
                Mft::open(&gpu, Settings { fast: true, ..s }, false)
            }) {
                Ok(m) => m,
                Err(e) => return drop(ready_tx.send(Err(e))),
            };
            let _ = ready_tx.send(Ok((mft.name.clone(), mft.generator.is_some())));
            let pump = mft.generator.clone().map(|g| {
                let g = Shared(g);
                std::thread::Builder::new().name("encoder events".into()).spawn(move || {
                    let g = g;
                    unsafe {
                        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                    }
                    while let Ok(e) = unsafe { g.0.GetEvent(MEDIA_EVENT_GENERATOR_GET_EVENT_FLAGS(0)) } {
                        if events.send(Msg::Event(unsafe { e.GetType() }.unwrap_or(0) as i32)).is_err() {
                            break;
                        }
                    }
                })
                .unwrap()
            });
            match mft.run(&rx, &mut sink, &skipped) {
                Ok(()) => mft.finish(&rx),
                Err(e) => crate::log::line(&format!("encoder stopped: {e:#}")),
            }
            unsafe {
                let _ = mft.mft.ProcessMessage(MFT_MESSAGE_COMMAND_FLUSH, 0);
                let _ = mft.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
                if let Ok(s) = mft.mft.cast::<IMFShutdown>() {
                    let _ = s.Shutdown();
                }
            }
            // The driver crashes if the encoder is released while its event queue is still being read.
            if let Some(p) = pump {
                let _ = p.join();
                // It may also still have a task of its own queued that touches the encoder: release it later.
                let parked = Shared((mft.generator.take(), mft.codec.clone(), mft.mft.clone(), mft.gpu.clone()));
                let _ = std::thread::Builder::new().name("encoder release".into()).spawn(move || {
                    let parked = parked;
                    unsafe {
                        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
                    }
                    std::thread::sleep(Duration::from_secs(2));
                    drop(parked);
                });
            }
        })?;
        let (name, hardware) = ready_rx.recv().context("encoder thread died")??;
        Ok(Encoder { tx, thread: Some(thread), name, hardware, missed })
    }
    /// Never blocks. If the encoder is busy only the newest frame is kept. Returns false once it has died.
    pub fn frame(&self, texture: ID3D11Texture2D, captured: Instant) -> bool {
        self.tx.send(Msg::Frame(Shared(texture), captured)).is_ok()
    }
    pub fn bitrate(&self, bps: u32) {
        let _ = self.tx.send(Msg::Bitrate(bps));
    }
    pub fn keyframe(&self) {
        let _ = self.tx.send(Msg::Key);
    }
}

impl Drop for Encoder {
    fn drop(&mut self) {
        let _ = self.tx.send(Msg::Stop);
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

struct Mft {
    mft: IMFTransform,
    codec: ICodecAPI,
    generator: Option<IMFMediaEventGenerator>,
    gpu: Gpu,
    settings: Settings,
    staging: Option<ID3D11Texture2D>,
    base: Instant,
    name: String,
    header: Vec<u8>,
    /// Frames given to a hardware encoder that have not come out yet.
    inside: u32,
}

fn set(codec: &ICodecAPI, key: &GUID, value: VARIANT) -> bool {
    unsafe { codec.SetValue(key, &value).is_ok() }
}

impl Mft {
    fn open(gpu: &Gpu, s: Settings, hardware: bool) -> Result<Mft> {
        unsafe {
            let output = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_H264 };
            let input = MFT_REGISTER_TYPE_INFO { guidMajorType: MFMediaType_Video, guidSubtype: MFVideoFormat_NV12 };
            let mut attributes = None;
            MFCreateAttributes(&mut attributes, 1)?;
            let attributes = attributes.unwrap();
            let flags = if hardware {
                let l = gpu.luid;
                let bytes = [l.LowPart.to_ne_bytes(), l.HighPart.to_ne_bytes()].concat();
                attributes.SetBlob(&MFT_ENUM_ADAPTER_LUID, &bytes)?;
                MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER
            } else {
                MFT_ENUM_FLAG_SYNCMFT | MFT_ENUM_FLAG_SORTANDFILTER
            };
            let (mut list, mut count) = (std::ptr::null_mut(), 0);
            MFTEnum2(MFT_CATEGORY_VIDEO_ENCODER, flags, Some(&input), Some(&output), &attributes, &mut list, &mut count)?;
            let found: Vec<IMFActivate> = (0..count as usize).filter_map(|i| std::ptr::read(list.add(i))).collect();
            CoTaskMemFree(Some(list as _));
            let mut last = anyhow::anyhow!("no H.264 encoder");
            for activate in found {
                match Self::configure(gpu, s, hardware, &activate) {
                    Ok(m) => return Ok(m),
                    Err(e) => last = e,
                }
            }
            Err(last)
        }
    }

    unsafe fn configure(gpu: &Gpu, s: Settings, hardware: bool, activate: &IMFActivate) -> Result<Mft> {
        unsafe {
            let mut name = windows::core::PWSTR::null();
            let mut len = 0;
            let _ = activate.GetAllocatedString(&MFT_FRIENDLY_NAME_Attribute, &mut name, &mut len);
            let label = if name.is_null() { "H.264".into() } else { name.to_string().unwrap_or_default() };
            CoTaskMemFree(Some(name.0 as _));
            let mft: IMFTransform = activate.ActivateObject()?;
            if hardware {
                let a = mft.GetAttributes()?;
                a.SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)?;
                mft.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, gpu.manager.as_raw() as usize)?;
            }
            let codec: ICodecAPI = mft.cast()?;
            // Some drivers only accept these before the media types are set, others after: do both.
            let tune = |codec: &ICodecAPI| {
                set(codec, &CODECAPI_AVEncCommonRateControlMode, VARIANT::from(eAVEncCommonRateControlMode_CBR.0 as u32));
                set(codec, &CODECAPI_AVLowLatencyMode, VARIANT::from(true));
                // The encoder takes one frame at a time: above 2K60 only its fastest preset keeps up (about 1 dB less clear).
                let fast = s.fast || s.size.0 as u64 * s.size.1 as u64 * s.fps as u64 > 2560 * 1600 * 60;
                set(codec, &CODECAPI_AVEncCommonQualityVsSpeed, VARIANT::from(if fast { 0u32 } else { 50 }));
                #[cfg(feature = "testing")]
                if let Ok(v) = std::env::var("QVS") {
                    set(codec, &CODECAPI_AVEncCommonQualityVsSpeed, VARIANT::from(v.parse::<u32>().unwrap()));
                }
                set(codec, &CODECAPI_AVEncMPVDefaultBPictureCount, VARIANT::from(0u32));
                set(codec, &CODECAPI_AVEncMPVGOPSize, VARIANT::from(s.fps * 3600));
                set(codec, &CODECAPI_AVEncCommonMeanBitRate, VARIANT::from(s.bitrate));
                set(codec, &CODECAPI_AVEncCommonBufferSize, VARIANT::from(vbv(s.bitrate, s.prompt)));
            };
            tune(&codec);
            let packed = |a: u32, b: u32| ((a as u64) << 32) | b as u64;
            let common = |t: &IMFMediaType, sub: &GUID| -> windows::core::Result<()> {
                t.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                t.SetGUID(&MF_MT_SUBTYPE, sub)?;
                t.SetUINT64(&MF_MT_FRAME_SIZE, packed(s.size.0, s.size.1))?;
                t.SetUINT64(&MF_MT_FRAME_RATE, packed(s.fps, 1))?;
                t.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, packed(1, 1))?;
                t.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                t.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
                t.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
                t.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32)?;
                t.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)
            };
            let out = MFCreateMediaType()?;
            common(&out, &MFVideoFormat_H264)?;
            out.SetUINT32(&MF_MT_AVG_BITRATE, s.bitrate)?;
            out.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
            mft.SetOutputType(0, &out, 0).context("encoder rejected this size")?;
            let input = MFCreateMediaType()?;
            common(&input, &MFVideoFormat_NV12)?;
            mft.SetInputType(0, &input, 0)?;
            tune(&codec);
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
            mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
            let generator = if hardware { Some(mft.cast()?) } else { None };
            Ok(Mft { mft, codec, generator, gpu: gpu.clone(), settings: s, staging: None, base: Instant::now(), name: label, header: vec![], inside: 0 })
        }
    }

    /// Lets the frames being compressed come out before the encoder is stopped.
    fn finish(&mut self, rx: &Receiver<Msg>) {
        let end = Instant::now() + Duration::from_millis(200);
        while self.inside > 0
            && let Ok(m) = rx.recv_timeout(end.saturating_duration_since(Instant::now()))
        {
            if matches!(m, Msg::Event(e) if e == METransformHaveOutput.0) && self.output().is_err() {
                break;
            }
        }
    }

    fn run(&mut self, rx: &Receiver<Msg>, sink: &mut dyn FnMut(Encoded), missed: &AtomicU64) -> Result<()> {
        let mut wanted = 0;
        let mut waiting: Option<(Shared<ID3D11Texture2D>, Instant)> = None;
        let mut next = None;
        while let Some(msg) = next.take().or_else(|| rx.recv().ok()) {
            match msg {
                Msg::Stop => break,
                Msg::Event(e) if e == METransformNeedInput.0 => wanted += 1,
                Msg::Event(e) if e == METransformHaveOutput.0 => {
                    if let Some(f) = self.output()? {
                        sink(f);
                    }
                }
                Msg::Event(e) if e == MEError.0 => bail!("encoder reported an error"),
                Msg::Event(_) => {}
                Msg::Frame(t, at) => {
                    if waiting.replace((t, at)).is_some() {
                        missed.fetch_add(1, Relaxed);
                    }
                }
                Msg::Bitrate(b) => {
                    set(&self.codec, &CODECAPI_AVEncCommonMeanBitRate, VARIANT::from(b));
                    set(&self.codec, &CODECAPI_AVEncCommonBufferSize, VARIANT::from(vbv(b, self.settings.prompt)));
                }
                Msg::Key => {
                    set(&self.codec, &CODECAPI_AVEncVideoForceKeyFrame, VARIANT::from(1u32));
                }
            }
            if self.generator.is_none() {
                // Encoding happens right here, so catch up to the newest frame first.
                next = rx.try_recv().ok();
                if next.is_none() && let Some((t, at)) = waiting.take() {
                    self.input(&t.0, at)?;
                    while let Some(f) = self.output()? {
                        sink(f);
                    }
                }
            } else if wanted > 0
                && let Some((t, at)) = waiting.take()
            {
                wanted -= 1;
                self.input(&t.0, at)?;
            }
        }
        Ok(())
    }

    fn input(&mut self, texture: &ID3D11Texture2D, at: Instant) -> Result<()> {
        unsafe {
            let buffer = if self.generator.is_some() {
                let b = MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, texture, 0, false)?;
                b.SetCurrentLength(b.cast::<IMF2DBuffer>()?.GetContiguousLength()?)?;
                b
            } else {
                self.system_copy(texture)?
            };
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            sample.SetSampleTime(at.saturating_duration_since(self.base).as_nanos() as i64 / 100)?;
            sample.SetSampleDuration(10_000_000 / self.settings.fps as i64)?;
            self.mft.ProcessInput(0, &sample, 0)?;
            self.inside += 1;
        }
        Ok(())
    }

    unsafe fn system_copy(&mut self, texture: &ID3D11Texture2D) -> Result<IMFMediaBuffer> {
        unsafe {
            let (w, h) = size_of(texture);
            if self.staging.is_none() {
                self.staging = Some(self.gpu.staging(w, h, DXGI_FORMAT_NV12)?);
            }
            let staging = self.staging.as_ref().unwrap();
            self.gpu.ctx.CopyResource(staging, texture);
            let mut map = D3D11_MAPPED_SUBRESOURCE::default();
            self.gpu.ctx.Map(staging, 0, D3D11_MAP_READ, 0, Some(&mut map))?;
            let (w, rows) = (w as usize, (h + h / 2) as usize);
            let buffer = MFCreateMemoryBuffer((w * rows) as u32)?;
            let mut p = std::ptr::null_mut();
            buffer.Lock(&mut p, None, None)?;
            for y in 0..rows {
                std::ptr::copy_nonoverlapping((map.pData as *const u8).add(y * map.RowPitch as usize), p.add(y * w), w);
            }
            buffer.Unlock()?;
            buffer.SetCurrentLength((w * rows) as u32)?;
            self.gpu.ctx.Unmap(staging, 0);
            Ok(buffer)
        }
    }

    fn output(&mut self) -> Result<Option<Encoded>> {
        unsafe {
            let info = self.mft.GetOutputStreamInfo(0)?;
            let provides = info.dwFlags & (MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 | MFT_OUTPUT_STREAM_CAN_PROVIDE_SAMPLES.0) as u32 != 0;
            let mut out = MFT_OUTPUT_DATA_BUFFER::default();
            if !provides {
                let sample = MFCreateSample()?;
                sample.AddBuffer(&MFCreateMemoryBuffer(info.cbSize.max(1 << 20))?)?;
                out.pSample = ManuallyDrop::new(Some(sample));
            }
            let mut status = 0;
            let result = self.mft.ProcessOutput(0, std::slice::from_mut(&mut out), &mut status);
            let sample = ManuallyDrop::into_inner(std::mem::take(&mut out.pSample));
            drop(ManuallyDrop::into_inner(std::mem::take(&mut out.pEvents)));
            match result {
                Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(None),
                Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                    let t = self.mft.GetOutputAvailableType(0, 0)?;
                    self.mft.SetOutputType(0, &t, 0)?;
                    return Ok(None);
                }
                other => other?,
            }
            self.inside = self.inside.saturating_sub(1);
            let sample = sample.context("encoder returned no sample")?;
            let key = sample.GetUINT32(&MFSampleExtension_CleanPoint).unwrap_or(0) != 0;
            let captured = self.base + Duration::from_nanos(sample.GetSampleTime()?.max(0) as u64 * 100);
            let buffer = sample.ConvertToContiguousBuffer()?;
            let (mut p, mut len) = (std::ptr::null_mut(), 0);
            buffer.Lock(&mut p, None, Some(&mut len))?;
            let bytes = std::slice::from_raw_parts(p, len as usize);
            // A viewer can only start on a keyframe that carries its own parameter sets.
            let data: Arc<[u8]> = if key && !has_sps(bytes) {
                if self.header.is_empty()
                    && let Ok(t) = self.mft.GetOutputCurrentType(0)
                    && let Ok(size) = t.GetBlobSize(&MF_MT_MPEG_SEQUENCE_HEADER)
                {
                    self.header = vec![0; size as usize];
                    let _ = t.GetBlob(&MF_MT_MPEG_SEQUENCE_HEADER, &mut self.header, None);
                }
                [&self.header[..], bytes].concat().into()
            } else {
                bytes.into()
            };
            buffer.Unlock()?;
            Ok(Some(Encoded { data, key, captured }))
        }
    }
}

/// Over half a second of buffer: sudden changes stay sharp, and the viewer's cushion absorbs the larger frames.
fn vbv(bitrate: u32, prompt: bool) -> u32 {
    #[cfg(feature = "testing")]
    if let Some(ms) = std::env::var("VBV").ok().and_then(|v| v.parse::<u64>().ok()) {
        return (bitrate as u64 * ms / 1000) as u32;
    }
    if prompt { bitrate / 20 } else { bitrate / 5 * 3 }
}

pub fn has_sps(annexb: &[u8]) -> bool {
    annexb.windows(4).take(256).any(|w| w[0] == 0 && w[1] == 0 && w[2] == 1 && w[3] & 0x1f == 7)
}
