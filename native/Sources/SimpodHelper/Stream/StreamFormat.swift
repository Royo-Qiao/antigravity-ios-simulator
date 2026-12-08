//  Modified from Simpod (Apache-2.0) by Royo-Qiao on 2026-12-07: pass fps & maxDim to MJPEGStream.
import Foundation

enum StreamFormat: String {
    case mjpeg
    case avcc

    func makeStream(
        sink: FrameSink,
        quality: Double,
        fps: Int = 60,
        bitrate: Int = 8_000_000,
        maxDim: Int = 1600
    ) -> any Stream {
        switch self {
        case .mjpeg:
            return MJPEGStream(sink: sink, quality: quality, fps: fps, maxDim: maxDim)
        case .avcc:
            return AVCCStream(
                sink: sink, quality: quality, fps: fps, bitrate: bitrate
            )
        }
    }

    func makeParser() -> FrameParser {
        switch self {
        case .mjpeg: return MJPEGFrameParser()
        case .avcc:  return AVCCFrameParser()
        }
    }
}
