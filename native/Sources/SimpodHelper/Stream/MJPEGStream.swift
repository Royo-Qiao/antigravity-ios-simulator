//  Modified from Simpod (Apache-2.0) by Royo-Qiao on 2026-12-07:
//  zero-backlog frame coalescing, FPS pacing, and configurable maxDim.
import Foundation
import CoreMedia
import CoreImage
import IOSurface
import CoreVideo

final class MJPEGStream: Stream, @unchecked Sendable {
    private let lock = NSLock()
    private let jpeg: JPEGEncoder
    private let sink: FrameSink
    private let scaler = IOSurfaceScaler()
    private let fps: Int
    private let maxDim: Int
    private var frameCapture: SimulatorFrameCapture?
    private var lastSeed: UInt32 = 0
    private var hasEmittedFirst = false
    private var isEncoding = false
    private var pendingSurface: IOSurface?
    private var lastEmitTime: CFAbsoluteTime = 0
    private var trailingTimer: DispatchSourceTimer?
    private let queue = DispatchQueue(label: "simpod.mjpeg.stream", qos: .userInteractive)

    init(sink: FrameSink, quality: Double, fps: Int = 60, maxDim: Int = 1600) {
        self.sink = sink
        self.fps = max(1, min(120, fps))
        self.maxDim = maxDim
        sink.write(MJPEGEnvelope.header)
        self.jpeg = JPEGEncoder(quality: quality)
    }

    func start(frameCapture: SimulatorFrameCapture) throws {
        self.frameCapture = frameCapture
        try frameCapture.start { [weak self] surface in
            self?.handle(surface)
        }
    }

    func stop() {
        lock.lock()
        trailingTimer?.cancel()
        trailingTimer = nil
        pendingSurface = nil
        lock.unlock()
        frameCapture?.stop()
        frameCapture = nil
    }

    func requestKeyframe() {}
    func requestSnapshot() {
        if let surf = frameCapture?.snapshotSurface() {
            queue.async { [weak self] in self?.encode(surf) }
        }
    }

    private func handle(_ surface: IOSurface) {
        var seed: UInt32 = 0
        surface.lock(options: .readOnly, seed: &seed)
        surface.unlock(options: .readOnly, seed: nil)

        lock.lock()
        if hasEmittedFirst && seed == lastSeed {
            lock.unlock()
            return
        }
        lastSeed = seed
        hasEmittedFirst = true

        if isEncoding {
            pendingSurface = surface
            lock.unlock()
            return
        }

        let now = CFAbsoluteTimeGetCurrent()
        let minInterval = 1.0 / Double(fps)
        let elapsed = now - lastEmitTime
        if elapsed < minInterval {
            pendingSurface = surface
            if trailingTimer == nil {
                let wait = max(0.002, minInterval - elapsed)
                let t = DispatchSource.makeTimerSource(queue: queue)
                t.schedule(deadline: .now() + wait)
                t.setEventHandler { [weak self] in self?.flushPending() }
                trailingTimer = t
                t.resume()
            }
            lock.unlock()
            return
        }

        isEncoding = true
        lastEmitTime = now
        lock.unlock()

        queue.async { [weak self] in
            self?.encodeLoop(surface)
        }
    }

    private func flushPending() {
        lock.lock()
        trailingTimer?.cancel()
        trailingTimer = nil
        guard !isEncoding, let next = pendingSurface else {
            lock.unlock()
            return
        }
        pendingSurface = nil
        isEncoding = true
        lastEmitTime = CFAbsoluteTimeGetCurrent()
        lock.unlock()
        encodeLoop(next)
    }

    private func encodeLoop(_ surface: IOSurface) {
        encode(surface)
        lock.lock()
        if let next = pendingSurface {
            let now = CFAbsoluteTimeGetCurrent()
            let minInterval = 1.0 / Double(fps)
            let elapsed = now - lastEmitTime
            if elapsed >= minInterval {
                pendingSurface = nil
                lastEmitTime = now
                lock.unlock()
                encodeLoop(next)
                return
            } else {
                isEncoding = false
                if trailingTimer == nil {
                    let wait = max(0.002, minInterval - elapsed)
                    let t = DispatchSource.makeTimerSource(queue: queue)
                    t.schedule(deadline: .now() + wait)
                    t.setEventHandler { [weak self] in self?.flushPending() }
                    trailingTimer = t
                    t.resume()
                }
                lock.unlock()
                return
            }
        }
        isEncoding = false
        lock.unlock()
    }

    private func encode(_ surface: IOSurface) {
        guard let pb = scaler.downscale(surface, scale: 1, maxDimension: maxDim) else { return }
        guard let bytes = jpeg.encode(pb) else { return }
        sink.write(MJPEGEnvelope.send(frame: bytes))
    }
}
