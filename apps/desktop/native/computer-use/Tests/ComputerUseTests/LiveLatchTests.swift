import XCTest
@testable import wevir_computer_use

final class LiveLatchTests: XCTestCase {
  func testRedirectAndCancellationAreImmediate() {
    for i in 1...20 {
      let token = String(i)
      LiveLatch.receive(["op":"live_begin","params":["token":token]])
      XCTAssertTrue(LiveLatch.active(token))
      LiveLatch.receive(["op":"live_begin","params":["token":"replacement"]])
      XCTAssertThrowsError(try LiveLatch.check(token))
      LiveLatch.receive(["op":"live_cancel","params":JSON()])
      XCTAssertFalse(LiveLatch.active("replacement"))
    }
  }
}
