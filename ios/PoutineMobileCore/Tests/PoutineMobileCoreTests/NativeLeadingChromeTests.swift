import Testing
@testable import PoutineMobileCore

@Test func leadingChromeKeepsALeadingTitleAndAFortyFourPointMenu() {
  #expect(NativeLeadingChrome.menuButtonSide == 44)
  #expect(NativeLeadingChrome.contentInsetTop == 9)
  #expect(NativeLeadingChrome.contentInsetLeading == 4)
  #expect(NativeLeadingChrome.contentInsetBottom == 9)
  #expect(NativeLeadingChrome.contentInsetTrailing == 9)
  #expect(NativeLeadingChrome.clearsCenteredTitleView)
  #expect(NativeLeadingChrome.titleAlignsLeading)
  #expect(NativeLeadingChrome.titleTruncatesTail)
  #expect(NativeLeadingChrome.preservesActionButtonOrder)
  #expect(NativeLeadingChrome.tabsStackImageName == "poutine.tabs.stack")
}
