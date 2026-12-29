import AppKit
import CoreImage
import ScreenCaptureKit
import Vision

let liveExpired = HelperError(code: "computer_stopped", message: "Live observation expired.")

// stdin and the event tap must invalidate queued work even while the AX work queue is blocked.
enum LiveLatch {
  private static let lock = NSLock()
  private static var current: String?
  private static var confirming: CGRect?
  static func confirm(_ rect: CGRect?, token: String) {
    lock.withLock { if current == token { confirming = rect } }
  }
  static func physical(_ type: CGEventType, _ point: CGPoint) {
    // No input is in progress while a proposal is parked for the local approval button.
    let ignore = lock.withLock {
      guard let rect = confirming else { return false }
      return type == .mouseMoved || (type == .leftMouseDown && rect.contains(point))
    }
    if !ignore { cancel(notify: "live_takeover") }
  }
  private static var deadline = 0.0
  static var now: Double { ProcessInfo.processInfo.systemUptime }
  static func receive(_ request: JSON) {
    guard let op = request["op"] as? String, let params = request["params"] as? JSON else { return }
    if op == "live_begin" || op == "live_cancel" {
      cancel()
      if op == "live_begin", let token = params["token"] as? String {
        lock.withLock { current = token; deadline = now + 120 }
      }
    }
  }
  static func cancel(notify: String? = nil) {
    let old = lock.withLock { let old = current; current = nil; confirming = nil; return old }
    guard let old else { return }
    DispatchQueue.main.async { AgentCursor.clearMark() }
    if let notify { send(["event": notify, "token": old]) }
  }
  static func active(_ token: String) -> Bool {
    lock.withLock { current == token && now < deadline }
  }
  static func check(_ token: String) throws {
    if !active(token) { throw liveExpired }
  }
}

final class LiveCapture: NSObject, SCStreamOutput, SCStreamDelegate {
  private let filter: SCContentFilter
  private let config = SCStreamConfiguration()
  private let token: String
  private let queue = DispatchQueue(label: "si.wevir.live.frames")
  private let condition = NSCondition()
  private var latest: CVPixelBuffer?
  private var serial = 0
  private var at = 0.0
  private var stream: SCStream?
  private static let context = CIContext()
  var revision: Int { condition.withLock { serial } }

  init(_ window: WindowInfo, token: String) throws {
    guard let source = try Capture.shareableContent().windows.first(where: {
      $0.windowID == window.windowId && $0.owningApplication?.processID == window.pid && $0.frame == window.bounds
    }) else { throw HelperError(code:"computer_stale_ref",message:"Capture geometry changed.") }
    self.token = token
    filter = SCContentFilter(desktopIndependentWindow: source)
    super.init()
    let scale = min(2, 1280 / max(source.frame.width, source.frame.height))
    config.width = Int((source.frame.width * scale).rounded())
    config.height = Int((source.frame.height * scale).rounded())
    config.ignoreShadowsSingleWindow = true
    config.showsCursor = false
    config.capturesAudio = false
    config.minimumFrameInterval = CMTime(value: 1, timescale: 30)
    config.queueDepth = 3
    config.pixelFormat = kCVPixelFormatType_32BGRA
    let stream = SCStream(filter: filter, configuration: config, delegate: self)
    self.stream = stream
    try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
    try LiveLatch.check(token)
    stream.startCapture { [weak self] error in
      if error != nil { self?.lost() }
    }
  }

  func stop() {
    stream?.stopCapture(completionHandler: nil)
    stream = nil
    condition.withLock { latest = nil }
  }
  private func lost() {
    if LiveLatch.active(token) { LiveLatch.cancel(notify: "live_lost") }
  }
  func stream(_ stream: SCStream, didStopWithError error: Error) { lost() }
  func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
    guard LiveLatch.active(token), type == .screen, sample.isValid,
      let info = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
        as? [[SCStreamFrameInfo: Any]], let fields = info.first,
      fields[.status] as? Int == SCFrameStatus.complete.rawValue, let buffer = sample.imageBuffer
    else { return }
    condition.withLock {
      latest = buffer
      serial += 1
      at = sample.presentationTimeStamp.seconds
      condition.broadcast()
    }
    DispatchQueue.main.async { AgentCursor.clearMark() }
  }

  func wait(after seen: Int, seconds: Double) {
    condition.lock()
    defer { condition.unlock() }
    if seen == serial { _ = condition.wait(until: Date(timeIntervalSinceNow: seconds)) }
  }
  func image() throws -> CGImage {
    let (buffer, time) = condition.withLock { (latest, at) }
    if let buffer, abs(LiveLatch.now - time) < 0.5 {
      let ci = CIImage(cvPixelBuffer: buffer)
      if let image = Self.context.createCGImage(ci, from: ci.extent) { return image }
    }
    return try Capture.capture(filter: filter, configuration: config)
  }

  static func recognize(_ image: CGImage) throws -> [VNRecognizedTextObservation] {
    let request = VNRecognizeTextRequest()
    request.recognitionLanguages = ["zh-Hans","en-US"]
    try VNImageRequestHandler(cgImage: image).perform([request])
    return request.results ?? []
  }

  static func write(_ data: Data, id: UInt32) throws {
    guard data.count <= 2 * 1024 * 1024 else { throw liveExpired }
    var packet = [id.bigEndian, UInt32(data.count).bigEndian].withUnsafeBytes { Data($0) }
    packet.append(data)
    try FileHandle(fileDescriptor: 3, closeOnDealloc: false).write(contentsOf: packet)
  }
}
