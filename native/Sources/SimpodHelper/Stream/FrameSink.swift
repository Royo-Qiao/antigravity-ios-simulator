//
//  FrameSink.swift
//  SimpodHelper
//
//  Created by Tomiwa Idowu on 6/11/26.
//
import Foundation
import Hummingbird
import HummingbirdWebSocket
import NIOCore

/// A parser pulls discrete frames/messages out of a stream of arbitrary-sized
/// byte chunks. MJPEG and AVCC have very different framing rules, so each
/// gets its own implementation; `FrameSink` owns the dispatch & write side.
protocol FrameParser: AnyObject {
    func parse(_ chunk: Data) -> [Data]
}

/// Drains framed messages from an upstream encoder onto a WebSocket.
///
/// Writes are serialised through a `Task` chain so we never call `outbound.write`
/// from two places at once — Hummingbird's writer is not safe to re-enter
/// concurrently, and dropping ordering would corrupt the AVCC stream.
final class FrameSink: @unchecked Sendable {
    private let outbound: WebSocketOutboundWriter
    private let parser: FrameParser
    private let lock = NSLock()
    private var lastWrite: Task<Void, Never>?
    private var latestCoalescedFrame: ByteBuffer?
    private var isDrainingCoalesced = false

    init(outbound: WebSocketOutboundWriter, format: StreamFormat) {
        self.outbound = outbound
        self.parser = format.makeParser()
    }

    func write(_ data: Data) {
        for msg in parser.parse(data) {
            enqueue(msg)
        }
    }

    private func popNextCoalescedFrame() -> ByteBuffer? {
        lock.lock()
        defer { lock.unlock() }
        guard let next = latestCoalescedFrame else {
            isDrainingCoalesced = false
            return nil
        }
        latestCoalescedFrame = nil
        return next
    }

    /// Zero-scan direct JPEG frame path with latest-frame coalescing so slow
    /// consumers always see the newest frame with zero queue buildup.
    func writeDirectFrame(_ jpeg: Data) {
        let buf = ByteBuffer(bytes: jpeg)
        lock.lock()
        latestCoalescedFrame = buf
        if isDrainingCoalesced {
            lock.unlock()
            return
        }
        isDrainingCoalesced = true
        lock.unlock()

        let outbound = self.outbound
        Task { [weak self] in
            while let self, let next = self.popNextCoalescedFrame() {
                try? await outbound.write(.binary(next))
            }
        }
    }

    private func enqueue(_ data: Data) {
        let bytes = ByteBuffer(bytes: data)
        lock.lock()
        let prev = lastWrite
        let outbound = self.outbound
        // Each write awaits the previous one, forming a FIFO chain rooted in
        // the previous task. Once a frame is queued the prior task can fall
        // out of memory as soon as it finishes.
        lastWrite = Task {
            await prev?.value
            try? await outbound.write(.binary(bytes))
        }
        lock.unlock()
    }
}
