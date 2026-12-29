import AppKit
import Vision

private struct LiveNode {
  let element: AXUIElement
  let info: ElementInfo
  var name: String { info.name ?? info.value ?? "" }
}

private struct Scene {
  let nodes: [LiveNode]
  let fingerprint: String
  let scroll: [String]
  func contains(_ text: String) -> Bool {
    !text.isEmpty && nodes.contains { $0.name == text || $0.info.value == text }
  }
  func matches(_ target: String, _ operation: String) -> [LiveNode] {
    nodes.filter { node in
      let role = node.info.role
      if operation == "scroll" { return role == "AXScrollArea" }
      guard !target.isEmpty && node.name == target else { return false }
      switch operation {
      case "press": return role == "AXButton"
      case "setValue": return role == "AXTextField" || role == "AXTextArea"
      default: return role != "AXWindow"
      }
    }
  }
}

final class LiveControl {
  private static var browser: String?
  private static var current: LiveControl?
  private let token: String
  private let window: WindowInfo
  private let root: AXUIElement
  private let application: NSRunningApplication
  private let allow: [String:String]
  private let write: Bool
  private let capture: LiveCapture
  private var pending: (id: String, params: JSON, scene: Scene, node: LiveNode, expiry: Double)?
  private var actions = 0
  private var observed = -1
  private static let sensitive = try! NSRegularExpression(pattern:
    "(?i)password|passcode|keychain|verification code|sign in|log in|login|authenticat|payment|banking|checkout|purchase|transfer funds|place order|\\bpay\\b|wallet|securityagent|systemsettings|system preferences|privacy & security|密码|口令|钥匙串|验证码|凭据|登录|授权|认证|支付|交易|下单|转账|付款|银行|钱包|购买|理财|系统设置|api[ _-]?key|secret|token[=:]")
  private static func validate(_ text: String) throws {
    guard sensitive.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) == nil else {
      throw HelperError(code: "computer_denied", message: "Manual control required.")
    }
  }

  private init(_ params: JSON) throws {
    try Permissions.requireScreenRecording()
    try Permissions.requireAccessibility()
    try EscapeWatch.requireActive(params)
    guard let token = params["token"] as? String, let id = params["windowId"] as? Int,
      let pid = params["pid"] as? Int, pid != wevirPid, pid != getpid(),
      let window = Apps.windows().first(where: { $0.windowId == id && $0.pid == pid && $0.layer == 0 }),
      let app = onMain({ NSRunningApplication(processIdentifier: window.pid) }),
      let bundle = app.bundleIdentifier, bundle != "si.wevir.desktop",
      Gate.allowMap(params)[bundle] != nil, !window.bounds.isEmpty else { throw HelperError(code:"computer_not_granted",message:"Window identity changed.") }
    try Self.validate(bundle + " " + (window.title ?? ""))
    var roots: [AXUIElement] = []
    let until = LiveLatch.now + 0.5
    repeat {
      try LiveLatch.check(token)
      do {
        roots = try Accessibility.windows(pid: window.pid, windowId: id)
        break
      } catch let error as HelperError where error.code == "computer_window_not_found" {
        try Permissions.requireDesktop()
        Thread.sleep(forTimeInterval: 0.025)
      }
    } while LiveLatch.now < until
    guard roots.count == 1 else { throw HelperError(code:"computer_window_not_found",message:"No unique AX window.") }
    root = roots[0]
    self.token = token
    application = app
    self.window = window
    allow = Gate.allowMap(params)
    write = params["mode"] as? String == "operate"
    capture = try LiveCapture(window, token: token)
  }

  static func handle(_ op: String, _ params: JSON) throws -> JSON {
    if op == "live_cancel" || op == "live_begin" {
      current?.capture.stop()
      current = nil
      browser = nil
      if op == "live_cancel" { return [:] }
      try Permissions.requireDesktop()
      if params["browser"] as? Bool == true, let token = params["token"] as? String {
        try EscapeWatch.requireActive(params)
        try LiveLatch.check(token)
        guard params["mode"] as? String == "operate" else { throw liveExpired }
        browser = token
        return ["ready":true]
      }
      let run = try LiveControl(params)
      current = run
      try run.check()
      return ["ready": true]
    }
    if let token = browser, token == params["token"] as? String {
      try Permissions.requireDesktop()
      try LiveLatch.check(token)
      if op == "live_park", let raw = params["bounds"] as? NSDictionary,
        let bounds = CGRect(dictionaryRepresentation: raw) {
        LiveLatch.confirm(bounds, token:token)
        return [:]
      }
      guard op == "live_check" else { throw liveExpired }
      try EscapeWatch.requireActive(params)
      try Permissions.requireAccessibility()
      LiveLatch.confirm(nil,token:token)
      browser = nil
      return [:]
    }
    guard let run = current, params["token"] as? String == run.token else { throw liveExpired }
    try run.check()
    switch op {
    case "live_observe": return try run.observe(params)
    case "live_park":
      guard run.pending != nil, let raw = params["bounds"] as? NSDictionary,
        let bounds = CGRect(dictionaryRepresentation: raw) else { throw liveExpired }
      LiveLatch.confirm(bounds, token:run.token)
      return [:]
    case "live_commit":
      LiveLatch.confirm(nil, token:run.token)
      return try run.commit(params)
    case "live_frame": return try run.frame(params)
    default: throw liveExpired
    }
  }

  private func check() throws {
    try LiveLatch.check(token)
    try Permissions.requireDesktop()
    try Permissions.requireAccessibility()
    try Permissions.requireScreenRecording()
    guard !application.isTerminated,
      let found = Apps.windows().first(where: { $0.windowId == window.windowId }),
      found.bounds == window.bounds, found.pid == window.pid, found.layer == 0 else { throw liveExpired }
    try Self.validate(found.title ?? "")
  }

  private func scene() throws -> Scene {
    try check()
    let roots = try Accessibility.windows(pid: window.pid, windowId: Int(window.windowId))
    guard roots.count == 1, CFEqual(root, roots[0]) else {
      throw HelperError(code: "computer_stale_ref", message: "AX window changed.")
    }
    var queue = [root]
    var nodes = [LiveNode]()
    var hash = Hasher()
    var scroll = [String]()
    let end = LiveLatch.now + 0.8
    while let element = queue.popLast() {
      try LiveLatch.check(token)
      guard nodes.count < 800, LiveLatch.now < end else { throw liveExpired }
      let info = Accessibility.read(element)
      guard !info.role.isEmpty, info.subrole != "AXSecureTextField",
        !["AXSheet","AXDialog"].contains(info.role) else { throw liveExpired }
      let node = LiveNode(element: element, info: info)
      for text in [info.title,info.label,info.value,info.placeholder,info.subrole].compactMap({$0}) {
        try Self.validate(text)
        hash.combine(text)
      }
      hash.combine(info.role)
      if let box = info.frame {
        hash.combine(box.origin.x); hash.combine(box.origin.y)
        hash.combine(box.width); hash.combine(box.height)
      }
      hash.combine(info.enabled)
      hash.combine(info.focused)
      hash.combine(info.selected)
      if info.role == "AXScrollBar", let value = info.value { scroll.append(value) }
      nodes.append(node)
      queue.append(contentsOf: info.children)
    }
    return Scene(nodes: nodes, fingerprint: String(hash.finalize()), scroll: scroll)
  }

  private func observe(_ params: JSON) throws -> JSON {
    pending = nil
    let op = params["action"] as? String ?? ""
    let target = params["target"] as? String ?? ""
    if observed == capture.revision {
      capture.wait(after: observed, seconds: 0.18)
      if observed == capture.revision && params["poll"] as? Bool == true { return ["state":"waiting"] }
    }
    observed = capture.revision
    let scene = try scene()
    if let after = params["after"] as? String, !scene.contains(after) { return ["state":"waiting"] }
    if op == "wait" { return ["state":scene.contains(target) ? "verified" : "waiting"] }
    let matches = scene.matches(target, op)
    if matches.count > 1 { return ["state":"ambiguous"] }
    guard let node = matches.first, node.info.enabled, let rect = node.info.frame,
      !rect.isEmpty, window.bounds.contains(CGPoint(x:rect.midX,y:rect.midY)) else {
      if op == "mark", matches.isEmpty, params["ocr"] as? Bool == true {
        let image = try capture.image()
        let results = try LiveCapture.recognize(image).filter { $0.topCandidates(1).first?.string == target }
        if results.count == 1 {
          let box = results[0].boundingBox
          let w = window.bounds
          try check()
          guard observed == capture.revision else { return ["state":"waiting"] }
          AgentCursor.mark(CGRect(x:w.minX+box.minX*w.width, y:w.minY+(1-box.maxY)*w.height,
            width:box.width*w.width,height:box.height*w.height), token:token)
          return ["state":"marked"]
        }
      }
      return ["state":"waiting"]
    }
    try check()
    if op == "mark" {
      AgentCursor.mark(rect.intersection(window.bounds), token: token)
      return ["state":"marked"]
    }
    guard write, ["scroll","press","setValue","drag"].contains(op) else { throw liveExpired }
    let id = UUID().uuidString
    pending = (id, params, scene, node, LiveLatch.now + 12)
    return ["state":"ready","id":id,"fingerprint":scene.fingerprint]
  }

  private func commit(_ params: JSON) throws -> JSON {
    guard let proposal = pending, proposal.id == params["id"] as? String else { throw liveExpired }
    pending = nil
    let args = proposal.params
    let fresh = try scene()
    guard write, actions < 30, let op = args["action"] as? String, let app = Apps.info(pid: window.pid),
      let rect = proposal.node.info.frame else { throw liveExpired }
    let matched = fresh.matches(args["target"] as? String ?? "",op)
    guard matched.count == 1, CFEqual(matched[0].element, proposal.node.element) else {
      throw HelperError(code: "computer_stale_ref", message: "AX control changed.")
    }
    if fresh.fingerprint != proposal.scene.fingerprint {
      // 旧候选已经消费。只有未投递且目标未变的条件点击可以重新观察。
      guard op == "press", let after = args["after"] as? String, fresh.contains(after),
        matched[0].info.enabled, matched[0].info.frame == rect, LiveLatch.now < proposal.expiry
      else { throw HelperError(code: "computer_stale_ref", message: "AX scene changed.") }
      observed = -1
      return ["state": "scene_changed", "dispatched": false]
    }
    let element = matched[0].element
    let point = CGPoint(x:rect.midX,y:rect.midY)
    let kind: ActionKind = op == "press" ? .leftClick : op == "scroll" ? .scroll : op == "drag" ? .pointer : .value
    try Gate.check(app,kind,allow:allow)
    let value = args["value"] as? String ?? ""
    try Self.validate(value)
    guard !value.contains("\n") && !value.contains("\r") else { throw liveExpired }
    var input: JSON = ["allow":allow,"background":true,"pid":Int(window.pid),"windowId":Int(window.windowId),
      "scope":args["scope"] ?? "", "liveToken":token,"windowFrame":window.bounds.dictionaryRepresentation,
      "x":point.x,"y":point.y,"dy":value == "up" ? -6 : 6]
    if op == "drag" {
      let end = fresh.matches(value, "mark")
      guard end.count == 1, let box = end[0].info.frame else { throw liveExpired }
      input["from"] = ["x":point.x,"y":point.y]
      input["to"] = ["x":box.midX,"y":box.midY]
    }
    try check()
    guard LiveLatch.now < proposal.expiry else { throw liveExpired }
    if params["dry"] as? Bool == true { return ["state":"preview"] }
    actions += 1
    try LiveLatch.check(token)
    switch op {
    case "press":
      guard AXUIElementPerformAction(element,kAXPressAction as CFString) == .success else { return ["state":"unknown"] }
    case "setValue":
      guard AXUIElementSetAttributeValue(element,kAXValueAttribute as CFString,value as CFString) == .success else { return ["state":"unknown"] }
    case "scroll": _ = try Input.scroll(input)
    case "drag": _ = try Input.drag(input)
    default: throw liveExpired
    }
    let expect = args["expect"] as? String ?? proposal.node.name
    let until = LiveLatch.now + 1.2
    repeat {
      guard let result = try? scene() else { return ["state":"unknown"] }
      if op == "setValue" {
        if result.nodes.contains(where: { CFEqual($0.element,element) && $0.info.value == value }) {
          return ["state":"verified"]
        }
      } else if op == "scroll" {
        if !fresh.scroll.isEmpty && result.scroll.count == fresh.scroll.count && result.scroll != fresh.scroll {
          return ["state":"verified"]
        }
      } else if (result.nodes.first?.name == expect && fresh.nodes.first?.name != expect)
        || (!fresh.contains(expect) && result.contains(expect)) { return ["state":"verified"] }
      capture.wait(after:capture.revision,seconds:0.08)
    } while LiveLatch.now < until
    return ["state":"unknown"]
  }

  private func frame(_ params: JSON) throws -> JSON {
    capture.wait(after:0,seconds:0.4)
    let before = try scene()
    var result: JSON = ["revision":capture.revision, "fingerprint":before.fingerprint]
    if params["labels"] as? Bool == true {
      result["labels"] = before.nodes.dropFirst().filter { !$0.name.isEmpty && $0.info.role != "AXTextField" }
        .prefix(32).map { String($0.name.prefix(80)) }
    }
    if let id = params["image"] as? UInt32 {
      let revision = capture.revision
      let image = try capture.image()
      if params["inspect"] as? Bool == true {
        for line in try LiveCapture.recognize(image) {
          if let text = line.topCandidates(1).first?.string { try Self.validate(text) }
        }
      }
      let bytes = try Capture.encode(image, format:"jpeg")
      if params["inspect"] as? Bool == true {
        guard revision == capture.revision, try scene().fingerprint == before.fingerprint else { throw liveExpired }
      }
      try check()
      try LiveLatch.check(token)
      try LiveCapture.write(bytes,id:id)
      result["bytes"] = bytes.count
      if let point = CGEvent(source: nil)?.location, window.bounds.contains(point),
        Gate.target(at: point, ignore: [])?.pid == window.pid,
        Apps.windows().first(where: { $0.layer == 0 && $0.bounds.contains(point) })?.windowId == window.windowId {
        result["pointer"] = [Int((point.x - window.bounds.minX) * CGFloat(image.width) / window.bounds.width),
          Int((point.y - window.bounds.minY) * CGFloat(image.height) / window.bounds.height)]
      }
    }
    return result
  }
}
