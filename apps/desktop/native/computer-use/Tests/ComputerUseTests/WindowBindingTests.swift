import AppKit
import XCTest
@testable import wevir_computer_use

final class WindowBindingTests: XCTestCase {
  private let bounds = CGRect(x: -1000, y: 60, width: 600, height: 320)

  private func window(_ id: CGWindowID, pid: pid_t = 31, dx: CGFloat = 0) -> WindowInfo {
    WindowInfo(windowId: id, pid: pid, ownerName: "App", title: "Document",
      bounds: bounds.offsetBy(dx: dx, dy: 0), layer: 0, alpha: 1)
  }

  func testUniqueGeometryAllowsRoundingAndUnrelatedWindows() {
    let target = window(10)
    let windows = [window(11, dx: 50), window(12, pid: 32), target]
    XCTAssertTrue(Accessibility.uniquelyMatches(bounds.offsetBy(dx: 0.5, dy: -1),
      target: target, windows: windows))
    XCTAssertFalse(Accessibility.uniquelyMatches(bounds.offsetBy(dx: 50, dy: 0),
      target: target, windows: windows))
    XCTAssertFalse(Accessibility.uniquelyMatches(bounds.insetBy(dx: 0, dy: 1),
      target: target, windows: windows))
  }

  func testAnIdenticalOrNearlyIdenticalSiblingCannotBeDisambiguatedByFocus() {
    let target = window(10)
    for offset: CGFloat in [0, 1, -1] {
      let sibling = window(11, dx: offset)
      XCTAssertFalse(Accessibility.uniquelyMatches(bounds, target: target, windows: [target, sibling]))
      XCTAssertFalse(Accessibility.uniquelyMatches(bounds, target: target, windows: [sibling, target]))
    }
  }
}
