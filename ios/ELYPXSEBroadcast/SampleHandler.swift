import ReplayKit
import CoreMedia
import AVFoundation

class SampleHandler: RPBroadcastSampleHandler {
    private let server = USBStreamServer(port: 28200)
    private let encoder = H264Encoder()
    private var lastWidth: Int32 = 0
    private var lastHeight: Int32 = 0
    private var lastAudioSampleRate: Int = 48000

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        encoder.onResolutionChanged = { [weak self] width, height in
            self?.lastWidth = width
            self?.lastHeight = height
            self?.sendMetadata()
        }

        encoder.onEncodedFrame = { [weak self] annexB, isKeyframe, timestampUs in
            guard let self else { return }
            let flags: UInt8 = isKeyframe ? 0x01 : 0x00
            let packet = PacketFramer.frame(
                type: .videoH264,
                flags: flags,
                timestampUs: timestampUs,
                payload: annexB
            )
            self.server.send(packet: packet, isVideo: true, isImportant: isKeyframe)
        }

        server.onClientConnected = { [weak self] in
            guard let self else { return }
            self.encoder.requestKeyframe()
            self.sendMetadata()
        }

        server.start()
    }

    override func broadcastPaused() {}

    override func broadcastResumed() {
        encoder.requestKeyframe()
    }

    override func broadcastFinished() {
        encoder.invalidate()
        server.stop()
    }

    override func processSampleBuffer(_ sampleBuffer: CMSampleBuffer, with sampleBufferType: RPSampleBufferType) {
        switch sampleBufferType {
        case .video:
            encoder.encode(sampleBuffer: sampleBuffer)
        case .audioApp:
            sendAudioSampleBuffer(sampleBuffer)
        case .audioMic:
            break
        @unknown default:
            break
        }
    }

    private func sendMetadata() {
        let json = "{\"width\":\(lastWidth),\"height\":\(lastHeight),\"fps\":60,\"audioSampleRate\":\(lastAudioSampleRate)}"
        guard let data = json.data(using: .utf8) else { return }
        let packet = PacketFramer.frame(type: .metadata, timestampUs: 0, payload: data)
        server.send(packet: packet, isVideo: false, isImportant: true)
    }

    private func sendAudioSampleBuffer(_ sampleBuffer: CMSampleBuffer) {
        guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc)?.pointee else {
            return
        }

        let sampleRate = Int(asbd.mSampleRate)
        if sampleRate > 0 && sampleRate != lastAudioSampleRate {
            lastAudioSampleRate = sampleRate
            sendMetadata()
        }

        // First query required AudioBufferList size (handles 1 or 2 buffers for non-interleaved stereo)
        var bufferListSizeNeeded = 0
        CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: &bufferListSizeNeeded,
            bufferListOut: nil,
            bufferListSize: 0,
            blockBufferAllocator: nil,
            blockBufferMemoryAllocator: nil,
            flags: 0,
            blockBufferOut: nil
        )
        guard bufferListSizeNeeded > 0 else { return }

        let rawListPtr = UnsafeMutableRawPointer.allocate(
            byteCount: bufferListSizeNeeded,
            alignment: MemoryLayout<AudioBufferList>.alignment
        )
        defer { rawListPtr.deallocate() }
        let audioBufferListPtr = rawListPtr.assumingMemoryBound(to: AudioBufferList.self)

        var blockBuffer: CMBlockBuffer?
        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: audioBufferListPtr,
            bufferListSize: bufferListSizeNeeded,
            blockBufferAllocator: kCFAllocatorDefault,
            blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: 0,
            blockBufferOut: &blockBuffer
        )
        guard status == noErr else { return }

        let buffers = UnsafeMutableAudioBufferListPointer(audioBufferListPtr)
        guard !buffers.isEmpty else { return }

        let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
        let isBigEndian = (asbd.mFormatFlags & kAudioFormatFlagIsBigEndian) != 0
        let bits = Int(asbd.mBitsPerChannel)
        let channels = Int(asbd.mChannelsPerFrame)
        let numFrames = CMSampleBufferGetNumSamples(sampleBuffer)
        guard numFrames > 0 else { return }

        // Output normalized interleaved 16-bit signed little-endian stereo PCM
        var outSamples = [Int16](repeating: 0, count: numFrames * 2)

        if buffers.count >= 2 {
            // Non-interleaved stereo (L in buffer 0, R in buffer 1)
            let leftBuf = buffers[0]
            let rightBuf = buffers[1]
            guard let lPtr = leftBuf.mData, let rPtr = rightBuf.mData else { return }

            for i in 0..<numFrames {
                outSamples[i * 2] = readSampleAsInt16(ptr: lPtr, index: i, isFloat: isFloat, isBigEndian: isBigEndian, bits: bits).littleEndian
                outSamples[i * 2 + 1] = readSampleAsInt16(ptr: rPtr, index: i, isFloat: isFloat, isBigEndian: isBigEndian, bits: bits).littleEndian
            }
        } else if let dataPtr = buffers[0].mData {
            if channels == 1 {
                // Mono -> duplicate to stereo
                for i in 0..<numFrames {
                    let s = readSampleAsInt16(ptr: dataPtr, index: i, isFloat: isFloat, isBigEndian: isBigEndian, bits: bits).littleEndian
                    outSamples[i * 2] = s
                    outSamples[i * 2 + 1] = s
                }
            } else {
                // Interleaved stereo
                for i in 0..<(numFrames * 2) {
                    outSamples[i] = readSampleAsInt16(ptr: dataPtr, index: i, isFloat: isFloat, isBigEndian: isBigEndian, bits: bits).littleEndian
                }
            }
        }

        let pcmData = outSamples.withUnsafeBytes { Data($0) }
        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let ptsSeconds = CMTimeGetSeconds(pts)
        let timestampUs: UInt64 = ptsSeconds.isFinite && ptsSeconds >= 0 ? UInt64(ptsSeconds * 1_000_000) : 0

        let packet = PacketFramer.frame(type: .audioPCM, timestampUs: timestampUs, payload: pcmData)
        server.send(packet: packet, isVideo: false, isImportant: false)
    }

    @inline(__always)
    private func readSampleAsInt16(
        ptr: UnsafeMutableRawPointer,
        index: Int,
        isFloat: Bool,
        isBigEndian: Bool,
        bits: Int
    ) -> Int16 {
        if isFloat && bits == 32 {
            let raw = ptr.assumingMemoryBound(to: UInt32.self)[index]
            let bitsVal = isBigEndian ? CFSwapInt32BigToHost(raw) : CFSwapInt32LittleToHost(raw)
            let f = Float(bitPattern: bitsVal)
            let clamped = max(-1.0, min(1.0, f))
            return Int16(clamped * Float(Int16.max))
        } else if bits == 16 {
            let raw = ptr.assumingMemoryBound(to: UInt16.self)[index]
            let val = isBigEndian ? CFSwapInt16BigToHost(raw) : CFSwapInt16LittleToHost(raw)
            return Int16(bitPattern: val)
        } else if bits == 32 {
            let raw = ptr.assumingMemoryBound(to: UInt32.self)[index]
            let val = isBigEndian ? CFSwapInt32BigToHost(raw) : CFSwapInt32LittleToHost(raw)
            return Int16(Int32(bitPattern: val) >> 16)
        }
        return 0
    }
}
