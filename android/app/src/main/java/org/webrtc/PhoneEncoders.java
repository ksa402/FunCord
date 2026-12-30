package org.webrtc;

import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * H.264 from the phone's video chip. The library passes over phones without a chip that it knows; those get the H.264
 * encoder every Android has, so nobody is left out. In this package because the encoder's parts are not public.
 */
public final class PhoneEncoders implements VideoEncoderFactory {
  private static final String AVC = "video/avc";
  private final HardwareVideoEncoderFactory chip; private final EglBase.Context egl;

  public PhoneEncoders(EglBase.Context egl) { this.egl = egl; chip = new HardwareVideoEncoderFactory(egl, false, true); }

  /** Whether a video chip does the work. Without one, large pictures would come slowly. */
  public boolean fast() { for (VideoCodecInfo c : chip.getSupportedCodecs()) if (h264(c)) return true; return false; }

  private static boolean h264(VideoCodecInfo c) { return "H264".equalsIgnoreCase(c.name); }

  @Override public VideoEncoder createEncoder(VideoCodecInfo c) {
    VideoEncoder known = chip.createEncoder(c); if (known != null || !h264(c)) return known;
    for (MediaCodecInfo i : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
      if (!i.isEncoder() || !Arrays.asList(i.getSupportedTypes()).contains(AVC)) continue;
      MediaCodecInfo.CodecCapabilities can = i.getCapabilitiesForType(AVC);
      Integer surface = MediaCodecUtils.selectColorFormat(MediaCodecUtils.TEXTURE_COLOR_FORMATS, can), plain = MediaCodecUtils.selectColorFormat(MediaCodecUtils.ENCODER_COLOR_FORMATS, can);
      if (plain == null) continue;
      return new HardwareVideoEncoder(new MediaCodecWrapperFactoryImpl(), i.getName(), VideoCodecMimeType.H264, surface, plain, c.params, 3600, 0, new BaseBitrateAdjuster(), egl instanceof EglBase14.Context ? (EglBase14.Context) egl : null);
    }
    return null;
  }

  @Override public VideoCodecInfo[] getSupportedCodecs() {
    List<VideoCodecInfo> all = new ArrayList<>(Arrays.asList(chip.getSupportedCodecs())); boolean has = false;
    for (VideoCodecInfo c : all) has |= h264(c);
    if (!has) all.add(H264Utils.DEFAULT_H264_BASELINE_PROFILE_CODEC);
    return all.toArray(new VideoCodecInfo[0]);
  }
}
