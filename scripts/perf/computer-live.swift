import AppKit

// Only the scorer knows the seed. stdout reports window identity and outcome, never layout.
func emit(_ value: [String: Any]) {
  var data = try! JSONSerialization.data(withJSONObject: value)
  data.append(10)
  FileHandle.standardOutput.write(data)
}

final class Board: NSView {
  var seed = UInt64(CommandLine.arguments[1])!
  let status = NSTextField(labelWithString: "")
  let draft = NSTextField()
  let button = NSButton()
  let other = NSButton()
  let list = NSScrollView()
  var target = CGRect.zero
  var decoy = CGRect.zero
  var mode = ""
  var started = 0.0
  var round = 0
  var count = 0
  var word = ""
  var now: Double { ProcessInfo.processInfo.systemUptime * 1000 }
  func next(_ limit: Int) -> Int {
    seed = seed &* 6364136223846793005 &+ 1
    return Int(seed >> 32) % limit
  }

  func setup() {
    status.frame = NSRect(x: 20, y: 312, width: 510, height: 26)
    draft.frame = NSRect(x: 20, y: 16, width: 250, height: 28)
    draft.placeholderString = "草稿"
    list.frame = NSRect(x: 400, y: 16, width: 145, height: 280)
    let rows = NSView(frame: NSRect(x: 0, y: 0, width: 120, height: 1800))
    for i in 0..<60 {
      let row = NSTextField(labelWithString: "Item \(i)")
      row.frame = NSRect(x: 8, y: i * 30, width: 100, height: 24)
      rows.addSubview(row)
    }
    list.documentView = rows
    list.hasVerticalScroller = true
    for b in [button, other] {
      b.target = self
      b.action = #selector(press(_:))
      b.bezelStyle = .rounded
      b.isHidden = true
    }
    for v: NSView in [status, button, other, draft, list] { addSubview(v) }
  }

  func begin(_ kind: String) {
    if mode == "semantic", ["left","right","unknown"].contains(kind) {
      let correct = kind == (target.minX < decoy.minX ? "left" : "right")
      emit(["correct": correct, "elapsed": now-started])
      return
    }
    round += 1
    let id = round
    mode = kind
    count = 0
    started = 0
    status.stringValue = "导入中"
    window?.title = "Fixture"
    button.isHidden = true
    other.isHidden = true
    list.isHidden = kind != "T"
    draft.isHidden = list.isHidden
    target = .zero
    needsDisplay = true
    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(200 + next(460))) {
      guard self.round == id else { return }
      self.present()
    }
  }

  func present() {
    target = CGRect(x: 25 + next(210), y: 70 + next(190), width: 90, height: 36)
    decoy = target.offsetBy(dx: 200, dy: 0)
    status.stringValue = "导入完成"
    if mode == "R2" || mode == "semantic" || mode == "drag" {
      if next(2) == 1 { swap(&target, &decoy) }
      word = ["上","左","大","多"][next(4)]
      status.stringValue = mode == "semantic" ? "选“\(word)”的反义词" : mode == "drag" ? "拖动圆到方框" : "点击圆形"
    } else if mode != "empty" {
      button.frame = target
      other.frame = decoy
      button.title = "预览"
      other.title = mode == "duplicate" ? button.title : "返回"
      button.isHidden = false
      other.isHidden = mode == "T"
    }
    needsDisplay = true
    window?.displayIfNeeded()
    started = now
    if mode == "semantic" { emit(["present": true]) }
  }

  override func draw(_ rect: NSRect) {
    guard !target.isEmpty else { return }
    if mode == "semantic" {
      let opposite = ["上":"下","左":"右","大":"小","多":"少"][word]!
      for (value, frame) in [(opposite,target),(word,decoy)] {
        (value as NSString).draw(in: frame, withAttributes: [.font:NSFont.systemFont(ofSize: 24), .foregroundColor:NSColor.labelColor])
      }
    } else if ["R2","drag"].contains(mode) {
      NSColor.labelColor.set()
      NSBezierPath(ovalIn: target).fill()
      NSBezierPath(rect: decoy).stroke()
    }
  }

  override func mouseDown(with event: NSEvent) {
    if mode != "drag" { score(target.contains(convert(event.locationInWindow, from:nil))) }
  }
  override func mouseUp(with event: NSEvent) {
    if mode == "drag" { score(decoy.contains(convert(event.locationInWindow, from:nil))) }
  }
  @objc func press(_ sender: NSButton) {
    score(sender === button && mode != "duplicate")
    if mode == "T" { NSAlert().beginSheetModal(for: window!) }
  }
  func score(_ hit: Bool) {
    let received = now
    count += 1
    let correct = hit && started > 0 && count == 1
    if correct {
      status.stringValue = "已打开"
      window?.title = "预览"
      button.isEnabled = false
      window?.displayIfNeeded()
      button.isEnabled = true
    }
    emit(["correct": correct, "elapsed": received - started, "effect": now - started])
  }
}

final class FixtureDelegate: NSObject, NSApplicationDelegate {
  private var window: NSWindow!
  private var controller: NSWindowController!
  private var sibling: NSWindow?
  @objc private func wrongWindow(_ sender: NSButton) {
    emit(["correct": false])
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSAccessibility.post(element: NSApplication.shared, notification: .created)
    let bar = NSMenu()
    let menu = NSMenu()
    menu.addItem(withTitle: "Quit Fixture", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
    let item = NSMenuItem()
    item.submenu = menu
    bar.addItem(item)
    NSApp.mainMenu = bar
    let rect = NSRect(x: 0, y: 0, width: 560, height: 360)
    window = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .resizable],
                      backing: .buffered, defer: false)
    let board = Board(frame: rect)
    window.contentView = board
    board.setup()
    window.setAccessibilityElement(true)
    window.setAccessibilityRole(.window)
    window.center()
    window.title = "Fixture"
    controller = NSWindowController(window: window)
    controller.showWindow(nil)
    window.orderFrontRegardless()
    NSAccessibility.post(element: window as Any, notification: .windowCreated)
    let variant = CommandLine.arguments.dropFirst(2).first
    if variant == "overlap" || variant == "sibling" {
      let second = NSWindow(contentRect: rect, styleMask: window.styleMask, backing: .buffered, defer: false)
      second.title = window.title
      let decoy = NSButton(title: "预览", target: self, action: #selector(wrongWindow(_:)))
      decoy.frame = NSRect(x: 40, y: 90, width: 100, height: 36)
      second.contentView?.addSubview(decoy)
      second.setFrame(window.frame.offsetBy(dx: variant == "overlap" ? 0 : 100, dy: 0), display: true)
      second.order(.below, relativeTo: window.windowNumber)
      sibling = second
    }
    if variant == "self" || variant == "overlap" || variant == "sibling" {
      // Simulate an app returning its own AX object for every window lookup.
      let app = NSApplication.shared
      app.setAccessibilityWindows([app])
      app.setAccessibilityMainWindow(app)
      app.setAccessibilityFocusedWindow(app)
      app.setAccessibilityChildren([app])
    }
    DispatchQueue.main.async {
      self.window.displayIfNeeded()
      emit(["windowId": self.window.windowNumber, "pid": Int(getpid())])
    }
    Thread.detachNewThread {
      while let kind = readLine() { DispatchQueue.main.async { board.begin(kind) } }
      exit(0)
    }
  }
}

let app = NSApplication.shared
let delegate = FixtureDelegate()
app.setActivationPolicy(.regular)
app.delegate = delegate
app.run()
