//! H.264 decoding on the graphics card, one frame in, one frame out.
use crate::gpu::Gpu;
use anyhow::{Context, Result};
use std::mem::ManuallyDrop;
use windows::Win32::Graphics::Direct3D11::ID3D11Texture2D;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::*;
use windows::Win32::System::Variant::VARIANT;
use windows::core::Interface;

pub struct Picture {
    pub texture: ID3D11Texture2D,
    pub slice: u32,
    pub size: (u32, u32),
    _sample: IMFSample, // keeps the decoder from reusing the surface
}

// Only ever used by one thread at a time.
unsafe impl Send for Decoder {}

pub struct Decoder {
    mft: IMFTransform,
    size: (u32, u32),
    clock: i64,
}

impl Decoder {
    pub fn new(gpu: &Gpu) -> Result<Decoder> {
        unsafe {
            let mft: IMFTransform = CoCreateInstance(&CLSID_MSH264DecoderMFT, None, CLSCTX_INPROC_SERVER)?;
            mft.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, gpu.manager.as_raw() as usize).context("no hardware H.264 decoding")?;
            mft.GetAttributes()?.SetUINT32(&MF_LOW_LATENCY, 1)?;
            if let Ok(codec) = mft.cast::<ICodecAPI>() {
                let _ = codec.SetValue(&CODECAPI_AVLowLatencyMode, &VARIANT::from(true));
            }
            let input = MFCreateMediaType()?;
            input.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            input.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)?;
            mft.SetInputType(0, &input, 0)?;
            let mut d = Decoder { mft, size: (0, 0), clock: 0 };
            d.choose_output()?;
            d.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)?;
            d.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)?;
            Ok(d)
        }
    }

    unsafe fn choose_output(&mut self) -> Result<()> {
        unsafe {
            for i in 0.. {
                let t = self.mft.GetOutputAvailableType(0, i)?;
                if t.GetGUID(&MF_MT_SUBTYPE)? != MFVideoFormat_NV12 {
                    continue;
                }
                self.mft.SetOutputType(0, &t, 0)?;
                let packed = t.GetUINT64(&MF_MT_FRAME_SIZE)?;
                self.size = ((packed >> 32) as u32, packed as u32);
                // Coded size is a multiple of 16; only this area holds the picture.
                let mut area = MFVideoArea::default();
                let bytes = std::slice::from_raw_parts_mut(&mut area as *mut _ as *mut u8, size_of::<MFVideoArea>());
                if t.GetBlob(&MF_MT_MINIMUM_DISPLAY_APERTURE, bytes, None).is_ok() && area.Area.cx > 0 {
                    self.size = (area.Area.cx as u32, area.Area.cy as u32);
                }
                break;
            }
        }
        Ok(())
    }

    pub fn decode(&mut self, data: &[u8], mut show: impl FnMut(Picture)) -> Result<()> {
        unsafe {
            let buffer = MFCreateMemoryBuffer(data.len() as u32)?;
            let mut p = std::ptr::null_mut();
            buffer.Lock(&mut p, None, None)?;
            std::ptr::copy_nonoverlapping(data.as_ptr(), p, data.len());
            buffer.Unlock()?;
            buffer.SetCurrentLength(data.len() as u32)?;
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            self.clock += 166_667;
            sample.SetSampleTime(self.clock)?;
            if let Err(e) = self.mft.ProcessInput(0, &sample, 0) {
                if e.code() != MF_E_NOTACCEPTING {
                    return Err(e.into());
                }
                while let Some(p) = self.output()? {
                    show(p);
                }
                self.mft.ProcessInput(0, &sample, 0)?;
            }
            while let Some(p) = self.output()? {
                show(p);
            }
        }
        Ok(())
    }

    unsafe fn output(&mut self) -> Result<Option<Picture>> {
        unsafe {
            loop {
                let mut out = MFT_OUTPUT_DATA_BUFFER::default();
                let mut status = 0;
                let result = self.mft.ProcessOutput(0, std::slice::from_mut(&mut out), &mut status);
                let sample = ManuallyDrop::into_inner(std::mem::take(&mut out.pSample));
                drop(ManuallyDrop::into_inner(std::mem::take(&mut out.pEvents)));
                match result {
                    Err(e) if e.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => return Ok(None),
                    Err(e) if e.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                        self.choose_output()?;
                        continue;
                    }
                    other => other?,
                }
                let sample = sample.context("decoder returned no picture")?;
                let buffer: IMFDXGIBuffer = sample.GetBufferByIndex(0)?.cast()?;
                let mut texture: Option<ID3D11Texture2D> = None;
                buffer.GetResource(&ID3D11Texture2D::IID, &mut texture as *mut _ as *mut _)?;
                return Ok(Some(Picture { texture: texture.unwrap(), slice: buffer.GetSubresourceIndex()?, size: self.size, _sample: sample }));
            }
        }
    }
}
