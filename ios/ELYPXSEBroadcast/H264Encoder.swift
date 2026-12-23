import Foundation
import VideoToolbox
import CoreMedia
import CoreVideo

/// Hardware H.264 VideoToolbox encoder outputting Annex-B NAL units.
final class H264Encoder {
    private var session: VTCompressionSession?
    private var currentWidth: Int32 = 0
    private var currentHeight: Int32 = 0
    private var forceKeyframe = false
    private let lock = NSLock()

    var onEncodedFrame: ((_ annexBData: Data, _ isKeyframe: Bool, _ timestampUs: UInt64) -> Void)?
    var onResolutionChanged: ((_ width: Int32, _ height: Int32) -> Void)?

    func requestKeyframe() {
        lock.lock()
        forceKeyframe = true
        lock.unlock()
    }

    func encode(sampleBuffer: CMSampleBuffer) {
        guard let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        let width = Int32(CVPixelBufferGetWidth(pixelBuffer))
        let height = Int32(CVPixelBufferGetHeight(pixelBuffer))
        guard width > 0 && height > 0 else { return }

        let alignedWidth = width & ~1
        let alignedHeight = height & ~1

        lock.lock()
        if session == nil || alignedWidth != currentWidth || alignedHeight != currentHeight {
            createSession(width: alignedWidth, height: alignedHeight)
            onResolutionChanged?(alignedWidth, alignedHeight)
        }

        guard let activeSession = session else {
            lock.unlock()
            return
        }

        var frameProperties: CFDictionary?
        if forceKeyframe {
            frameProperties = [kVTEncodeFrameOptionKey_ForceKeyFrame: true] as CFDictionary
            forceKeyframe = false
        }
        lock.unlock()

        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let duration = CMSampleBufferGetDuration(sampleBuffer)

        VTCompressionSessionEncodeFrame(
            activeSession,
            imageBuffer: pixelBuffer,
            presentationTimeStamp: pts,
            duration: duration,
            frameProperties: frameProperties,
            sourceFrameRefcon: nil,
            infoFlagsOut: nil
        )
    }

    func invalidate() {
        lock.lock()
        if let activeSession = session {
            VTCompressionSessionCompleteFrames(activeSession, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(activeSession)
            session = nil
        }
        currentWidth = 0
        currentHeight = 0
        lock.unlock()
    }

    private func createSession(width: Int32, height: Int32) {
        if let old = session {
            VTCompressionSessionInvalidate(old)
            session = nil
        }

        currentWidth = width
        currentHeight = height

        let callback: VTCompressionOutputCallback = { outputCallbackRefCon, _, status, _, sampleBuffer in
            guard status == noErr,
                  let refCon = outputCallbackRefCon,
                  let sampleBuffer = sampleBuffer else {
                return
            }
            let encoder = Unmanaged<H264Encoder>.fromOpaque(refCon).takeUnretainedValue()
            encoder.handleEncodedSampleBuffer(sampleBuffer)
        }

        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        var newSession: VTCompressionSession?
        let status = VTCompressionSessionCreate(
            allocator: kCFAllocatorDefault,
            width: width,
            height: height,
            codecType: kCMVideoCodecType_H264,
            encoderSpecification: nil,
            imageBufferAttributes: nil,
            compressedDataAllocator: nil,
            outputCallback: callback,
            refcon: selfPtr,
            compressionSessionOut: &newSession
        )

        guard status == noErr, let created = newSession else { return }

        // High bitrate over USB for crisp Retina text and zero motion blocking
        let bitrate = min(max(Int(width) * Int(height) * 10, 15_000_000), 35_000_000)
        let bytesPerSecond = (bitrate / 8) * 2
        let dataRateLimits: [NSNumber] = [NSNumber(value: bytesPerSecond), NSNumber(value: 1)]

        VTSessionSetProperty(created, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(created, key: kVTCompressionPropertyKey_ProfileLevel, value: kVTProfileLevel_H264_High_AutoLevel)
        VTSessionSetProperty(created, key: kVTCompressionPropertyKey_H264EntropyMode, value: kVTH264EntropyMode_CABAC)
        VTSessionSetProperty(created, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(created, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: 60 as CFNumber)
        VTSessionSetProperty(created, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: 180 as CFNumber)
        VTSessionSetProperty(created, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: 3.0 as CFNumber)
        VTSessionSetProperty(created, key: kVTCompressionPropertyKey_AverageBitRate, value: bitrate as CFNumber)
        VTSessionSetProperty(created, key: kVTCompressionPropertyKey_DataRateLimits, value: dataRateLimits as CFArray)

        VTCompressionSessionPrepareToEncodeFrames(created)
        session = created
        forceKeyframe = true
    }

    private func handleEncodedSampleBuffer(_ sampleBuffer: CMSampleBuffer) {
        guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[CFString: Any]],
              let first = attachments.first else {
            return
        }

        let notSync = (first[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false
        let isKeyframe = !notSync

        var annexB = Data()
        let startCode: [UInt8] = [0x00, 0x00, 0x00, 0x01]

        if isKeyframe, let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer) {
            var spsPtr: UnsafePointer<UInt8>?
            var spsLen: Int = 0
            var ppsPtr: UnsafePointer<UInt8>?
            var ppsLen: Int = 0

            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                formatDesc,
                parameterSetIndex: 0,
                parameterSetPointerOut: &spsPtr,
                parameterSetSizeOut: &spsLen,
                parameterSetCountOut: nil,
                nalUnitHeaderLengthOut: nil
            )
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(
                formatDesc,
                parameterSetIndex: 1,
                parameterSetPointerOut: &ppsPtr,
                parameterSetSizeOut: &ppsLen,
                parameterSetCountOut: nil,
                nalUnitHeaderLengthOut: nil
            )

            if let spsPtr, spsLen > 0 {
                annexB.append(contentsOf: startCode)
                annexB.append(spsPtr, count: spsLen)
            }
            if let ppsPtr, ppsLen > 0 {
                annexB.append(contentsOf: startCode)
                annexB.append(ppsPtr, count: ppsLen)
            }
        }

        guard let dataBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }
        var totalLength: Int = 0
        var dataPointer: UnsafeMutablePointer<Int8>?
        let status = CMBlockBufferGetDataPointer(
            dataBuffer,
            atOffset: 0,
            lengthAtOffsetOut: nil,
            totalLengthOut: &totalLength,
            dataPointerOut: &dataPointer
        )

        guard status == kCMBlockBufferNoErr, let ptr = dataPointer else { return }

        var offset = 0
        while offset + 4 <= totalLength {
            var naluLength: UInt32 = 0
            memcpy(&naluLength, ptr.advanced(by: offset), 4)
            naluLength = CFSwapInt32BigToHost(naluLength)
            offset += 4

            guard naluLength > 0, offset + Int(naluLength) <= totalLength else { break }

            annexB.append(contentsOf: startCode)
            let rawPtr = UnsafeRawPointer(ptr.advanced(by: offset)).assumingMemoryBound(to: UInt8.self)
            annexB.append(rawPtr, count: Int(naluLength))
            offset += Int(naluLength)
        }

        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let ptsSeconds = CMTimeGetSeconds(pts)
        let timestampUs: UInt64 = ptsSeconds.isFinite && ptsSeconds >= 0 ? UInt64(ptsSeconds * 1_000_000) : 0

        if !annexB.isEmpty {
            onEncodedFrame?(annexB, isKeyframe, timestampUs)
        }
    }
}
