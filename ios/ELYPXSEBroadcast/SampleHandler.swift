import ReplayKit
import CoreMedia
import AVFoundation

class SampleHandler: RPBroadcastSampleHandler {
    private let server = USBStreamServer(port: 28200)
    private let encoder = H264Encoder()
    private var lastWidth: Int32 = 0
    private var lastHeight: Int32 = 0

    override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
        encoder.onResolutionChanged = { [weak self] width, height in
            self?.lastWidth = width
            self?.lastHeight = height
            self?.sendMetadata(width: width, height: height)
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
            self.server.send(packet: packet, isKeyframe: isKeyframe)
        }

        server.onClientConnected = { [weak self] in
            guard let self else { return }
            self.encoder.requestKeyframe()
            if self.lastWidth > 0 && self.lastHeight > 0 {
                self.sendMetadata(width: self.lastWidth, height: self.lastHeight)
            }
        }

        server.start()
    }

    override func broadcastPaused() {
        // Keep USB listener alive while paused
    }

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

    private func sendMetadata(width: Int32, height: Int32) {
        let json = "{\"width\":\(width),\"height\":\(height),\"fps\":60}"
        guard let data = json.data(using: .utf8) else { return }
        let packet = PacketFramer.frame(type: .metadata, timestampUs: 0, payload: data)
        server.send(packet: packet, isKeyframe: true)
    }

    private func sendAudioSampleBuffer(_ sampleBuffer: CMSampleBuffer) {
        guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
              let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc)?.pointee else {
            return
        }

        var blockBuffer: CMBlockBuffer?
        var audioBufferList = AudioBufferList()
        let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
            sampleBuffer,
            bufferListSizeNeededOut: nil,
            bufferListOut: &audioBufferList,
            bufferListSize: MemoryLayout<AudioBufferList>.size,
            blockBufferAllocator: kCFAllocatorDefault,
            blockBufferMemoryAllocator: kCFAllocatorDefault,
            flags: 0,
            audioBufferListOut: &blockBuffer
        )

        guard status == noErr,
              let rawData = audioBufferList.mBuffers.mData,
              audioBufferList.mBuffers.mDataByteSize > 0 else {
            return
        }

        let byteCount = Int(audioBufferList.mBuffers.mDataByteSize)
        var pcmData: Data

        // ReplayKit typically delivers 16-bit big-endian or 32-bit float PCM.
        // Normalize to 16-bit signed little-endian PCM for the Windows receiver.
        if (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0 && asbd.mBitsPerChannel == 32 {
            let sampleCount = byteCount / 4
            let floatPtr = rawData.assumingMemoryBound(to: Float.self)
            var int16Samples = [Int16](repeating: 0, count: sampleCount)
            for i in 0..<sampleCount {
                let clamped = max(-1.0, min(1.0, floatPtr[i]))
                int16Samples[i] = Int16(clamped * Float(Int16.max)).littleEndian
            }
            pcmData = int16Samples.withUnsafeBytes { Data($0) }
        } else if (asbd.mFormatFlags & kAudioFormatFlagIsBigEndian) != 0 && asbd.mBitsPerChannel == 16 {
            let sampleCount = byteCount / 2
            let u16Ptr = rawData.assumingMemoryBound(to: UInt16.self)
            var int16Samples = [UInt16](repeating: 0, count: sampleCount)
            for i in 0..<sampleCount {
                int16Samples[i] = CFSwapInt16BigToHost(u16Ptr[i]).littleEndian
            }
            pcmData = int16Samples.withUnsafeBytes { Data($0) }
        } else {
            pcmData = Data(bytes: rawData, count: byteCount)
        }

        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let ptsSeconds = CMTimeGetSeconds(pts)
        let timestampUs: UInt64 = ptsSeconds.isFinite && ptsSeconds >= 0 ? UInt64(ptsSeconds * 1_000_000) : 0

        let packet = PacketFramer.frame(type: .audioPCM, timestampUs: timestampUs, payload: pcmData)
        server.send(packet: packet, isKeyframe: false)
    }
}
