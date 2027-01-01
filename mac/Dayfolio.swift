// The macOS window. It runs the Dayfolio program next to it with --shell and shows its page with the
// system's WebKit. See window.go for the agreement between the two.
import AppKit
import WebKit

let exitRestart: Int32 = 75
// The height of the page's own top bar. See --bar in app.css.
let barHeight: CGFloat = 52

// The page reaches up to the top edge. The window's buttons belong in the middle of its top bar, and AppKit
// moves them back to its own place at every layout.
final class Window: NSWindow {
  var bar = barHeight
  var full = false

  override func layoutIfNeeded() {
    super.layoutIfNeeded()
    let b = [ButtonType.closeButton, .miniaturizeButton, .zoomButton].compactMap { standardWindowButton($0) }
    guard !full, b.count == 3, let box = b[0].superview?.superview else { return }
    let step = b[1].frame.minX - b[0].frame.minX
    let place = NSRect(x: 0, y: frame.height - bar, width: frame.width, height: bar)
    if box.frame != place { box.frame = place }
    for (i, b) in b.enumerated() {
      let p = NSPoint(x: 19 + CGFloat(i) * step, y: (bar - b.frame.height) / 2)
      if b.frame.origin != p { b.setFrameOrigin(p) }
    }
  }
}

final class Page: WKWebView {
  // As in any title bar, the click that activates the window can already drag it.
  override func acceptsFirstMouse(for e: NSEvent?) -> Bool {
    guard let e, let w = window as? Window else { return false }
    return e.locationInWindow.y > bounds.height - w.bar
  }
}

final class App: NSObject, NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate,
  WKScriptMessageHandler
{
  var window: Window!
  var web: WKWebView!
  var outline: NSWindow?
  var outlineTitle: NSKeyValueObservation?
  var mouseDown: NSEvent?
  let engine = Process()
  let toEngine = Pipe()
  var page: URL?
  var closing = false

  func applicationDidFinishLaunching(_ n: Notification) {
    let c = WKWebViewConfiguration()
    c.applicationNameForUserAgent = "DayfolioApp"
    // The journal lives in the engine. The page itself keeps nothing.
    c.websiteDataStore = .nonPersistent()
    c.userContentController.add(self, name: "print")
    c.userContentController.addUserScript(
      WKUserScript(
        source: "window.print = () => webkit.messageHandlers.print.postMessage(document.title)",
        injectionTime: .atDocumentStart, forMainFrameOnly: true))
    c.userContentController.add(self, name: "zoom")
    c.userContentController.add(self, name: "bar")
    c.userContentController.add(self, name: "keys")
    c.userContentController.add(self, name: "raise")
    c.userContentController.addUserScript(
      WKUserScript(
        source: """
          document.documentElement.style.setProperty('--lights', '\(lights)px');
          addEventListener('mousedown', (e) => {
            const t = e.target, bar = t.closest('#bar, .sideTop') || t.matches('.veil') && e.clientY < \(barHeight);
            if (e.button || !bar || t.closest('button, a, input')) return;
            e.preventDefault();
            webkit.messageHandlers.bar.postMessage(e.detail === 2 ? 'zoom' : 'drag');
          });
          """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) {
      self.mouseDown = $0
      return $0
    }
    web = Page(frame: .zero, configuration: c)
    web.uiDelegate = self
    web.navigationDelegate = self
    web.allowsLinkPreview = false
    window = Window(
      contentRect: NSRect(x: 0, y: 0, width: 1450, height: 950),
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered,
      defer: false)
    window.title = "Dayfolio"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.tabbingMode = .disallowed
    // The page has no dark colours.
    window.appearance = NSAppearance(named: .aqua)
    window.backgroundColor = .white
    window.minSize = NSSize(width: 480, height: 480)
    window.contentView = web
    window.delegate = self
    window.isReleasedWhenClosed = false
    window.center()
    window.setFrameAutosaveName("main")
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    startEngine()
  }

  // MARK: Top bar

  // The room that the page leaves for the window's buttons, in the page's own pixels.
  var lights: CGFloat { window?.full == true ? 0 : 84 / (web?.pageZoom ?? 1) }

  func fitBar() {
    window.bar = barHeight * web.pageZoom
    window.layoutIfNeeded()
    web.evaluateJavaScript("document.documentElement.style.setProperty('--lights', '\(lights)px')")
  }

  func webView(_ v: WKWebView, didFinish n: WKNavigation!) { fitBar() }

  func windowWillEnterFullScreen(_ n: Notification) {
    window.full = true
    fitBar()
  }

  func windowDidExitFullScreen(_ n: Notification) {
    window.full = false
    fitBar()
  }

  func barMessage(_ what: String) {
    if window.full { return }
    if what == "drag" {
      // A click that ended before its message arrived must not leave the window stuck to the pointer.
      if let mouseDown, NSEvent.pressedMouseButtons & 1 == 1 { window.performDrag(with: mouseDown) }
      return
    }
    switch UserDefaults.standard.string(forKey: "AppleActionOnDoubleClick") {
    case "Minimize": window.performMiniaturize(nil)
    case "None": break
    default: window.performZoom(nil)
    }
  }

  // MARK: Engine

  func startEngine() {
    let out = Pipe()
    let err = Pipe()
    engine.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("Dayfolio")
    engine.arguments = ["--shell"]
    engine.standardInput = toEngine
    engine.standardOutput = out
    engine.standardError = err
    var text = Data()
    let address = DispatchGroup()
    address.enter()
    out.fileHandleForReading.readabilityHandler = { h in
      let d = h.availableData
      text.append(d)
      let end = text.firstIndex(of: 10)
      if end == nil && !d.isEmpty { return }
      h.readabilityHandler = nil
      if let end, let line = String(data: text[..<end], encoding: .utf8), let u = URL(string: line) {
        DispatchQueue.main.async {
          self.page = u
          self.web.load(URLRequest(url: u))
        }
      }
      address.leave()
    }
    engine.terminationHandler = { p in
      let why = String(data: err.fileHandleForReading.availableData, encoding: .utf8) ?? ""
      address.notify(queue: .main) { self.engineStopped(p.terminationStatus, why) }
    }
    do { try engine.run() } catch { engineStopped(1, error.localizedDescription) }
  }

  func engineStopped(_ status: Int32, _ why: String) {
    if closing { return }
    // It hands over the address of a copy that was already running, then stops.
    if status == 0 && page != nil { return }
    if status == exitRestart {
      // While this copy runs, the Dock gives a second one an icon of its own, and that icon stays. So the new
      // version opens after this one is gone.
      let open = Process()
      open.executableURL = URL(fileURLWithPath: "/bin/sh")
      open.arguments = [
        "-c", "while kill -0 $0 2>/dev/null; do sleep 0.1; done; exec /usr/bin/open -n \"$1\"",
        String(getpid()), Bundle.main.bundlePath,
      ]
      try? open.run()
    } else {
      let a = NSAlert()
      a.alertStyle = .critical
      a.messageText = page == nil ? "Dayfolio를 시작하지 못했습니다" : "Dayfolio가 예기치 않게 멈췄습니다"
      a.informativeText =
        page == nil ? why : "입력 중이던 내용을 복사한 뒤 앱을 다시 실행하세요. 저장한 일지는 그대로 있습니다.\n\n" + why
      a.runModal()
      // The page stays, so that text it could not save can still be copied.
      if page != nil { return }
    }
    closing = true
    NSApp.terminate(nil)
  }

  // MARK: Closing

  // Without its window there is nothing to do, so closing it quits and nothing keeps running.
  func windowShouldClose(_ w: NSWindow) -> Bool {
    if w == outline { return true }
    NSApp.terminate(nil)
    return false
  }

  func applicationShouldTerminate(_ a: NSApplication) -> NSApplication.TerminateReply {
    if closing || page == nil { return .terminateNow }
    var answered = false
    let answer = { (ready: Bool) in
      if answered { return }
      answered = true
      if !ready {
        let q = NSAlert()
        q.messageText = "저장하지 않은 내용이 있습니다"
        q.informativeText = "지금 종료하면 공유하지 않은 초안, 보내지 않은 질문, 저장 중인 내용이 사라집니다."
        q.addButton(withTitle: "계속 쓰기")
        q.addButton(withTitle: "종료").hasDestructiveAction = true
        if q.runModal() == .alertFirstButtonReturn {
          a.reply(toApplicationShouldTerminate: false)
          return
        }
      }
      self.closing = true
      a.reply(toApplicationShouldTerminate: true)
    }
    web.callAsyncJavaScript("return await window.readyToClose()", in: nil, in: .page) { r in
      answer((try? r.get()) as? Bool ?? false)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { answer(false) }
    return .terminateLater
  }

  func applicationWillTerminate(_ n: Notification) { try? toEngine.fileHandleForWriting.close() }

  func applicationShouldHandleReopen(_ a: NSApplication, hasVisibleWindows: Bool) -> Bool {
    window.makeKeyAndOrderFront(nil)
    return true
  }

  // MARK: Page

  func webView(
    _ v: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    let u = action.request.url
    if let u, let page, u.scheme == page.scheme, u.host == page.host, u.port == page.port {
      decisionHandler(.allow)
      return
    }
    decisionHandler(.cancel)
    if action.navigationType == .linkActivated, let u, ["http", "https"].contains(u.scheme) { NSWorkspace.shared.open(u) }
  }

  // The other window is filled anew by the page.
  func webViewWebContentProcessDidTerminate(_ v: WKWebView) {
    if v == web { v.reload() } else { outline?.close() }
  }

  // The page opens one window, for its outline (outline.js), and is the one that fills it. The first time it stands
  // beside this one as far as there is room.
  func webView(
    _ v: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures
  ) -> WKWebView? {
    guard a.request.url?.lastPathComponent == "outline.html" else { return nil }
    let page = WKWebView(frame: .zero, configuration: c)
    page.uiDelegate = self
    page.navigationDelegate = self
    page.allowsLinkPreview = false
    page.pageZoom = web.pageZoom
    let size = NSSize(width: f.width?.doubleValue ?? 460, height: f.height?.doubleValue ?? 720)
    let w = NSWindow(
      contentRect: NSRect(origin: .zero, size: size), styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered, defer: false)
    outlineTitle = page.observe(\.title) { p, _ in w.title = p.title ?? "" }
    w.tabbingMode = .disallowed
    w.collectionBehavior = .fullScreenAuxiliary
    w.appearance = window.appearance
    w.backgroundColor = .white
    w.minSize = NSSize(width: 320, height: 240)
    w.contentView = page
    w.delegate = self
    w.isReleasedWhenClosed = false
    if !w.setFrameUsingName("outline"), let room = window.screen?.visibleFrame {
      w.setFrameTopLeftPoint(NSPoint(x: min(window.frame.maxX, room.maxX - w.frame.width), y: window.frame.maxY))
    }
    w.setFrameAutosaveName("outline")
    w.makeKeyAndOrderFront(nil)
    outline = w
    return page
  }

  func webViewDidClose(_ v: WKWebView) { if v != web { outline?.close() } }

  func windowWillClose(_ n: Notification) {
    guard let w = n.object as? NSWindow, w == outline else { return }
    outlineTitle = nil
    outline = nil
    (w.contentView as? WKWebView)?.evaluateJavaScript("close()") // or the page would still write into it
  }

  func webView(
    _ v: WKWebView, runOpenPanelWith p: WKOpenPanelParameters, initiatedByFrame f: WKFrameInfo,
    completionHandler: @escaping ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = p.allowsMultipleSelection
    panel.canChooseDirectories = false
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }

  func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
    if m.name == "bar" { return barMessage(m.body as? String ?? "") }
    if m.name == "keys" { return setKeys(m.body as? [String: String] ?? [:]) }
    if m.name == "raise" { return (m.body as? String == "outline" ? outline : window)?.makeKeyAndOrderFront(nil) ?? () }
    if m.name == "zoom" {
      web.pageZoom = m.body as? CGFloat ?? 1
      (outline?.contentView as? WKWebView)?.pageZoom = web.pageZoom
      return fitBar()
    }
    let info = NSPrintInfo.shared.copy() as! NSPrintInfo
    info.horizontalPagination = .fit
    info.isVerticallyCentered = false
    let op = web.printOperation(with: info)
    // WebKit prints blank pages until its print view has a size.
    op.view?.frame = NSRect(origin: .zero, size: info.paperSize)
    op.jobTitle = m.body as? String
    op.runModal(for: window, delegate: nil, didRun: nil, contextInfo: nil)
  }

  // The keys of the menu items as the page has them, changed or not: "mod shift t", or empty for none. The hidden item
  // keeps the system's own key.
  func setKeys(_ keys: [String: String]) {
    let masks: [String: NSEvent.ModifierFlags] = ["mod": .command, "alt": .option, "shift": .shift]
    for item in NSApp.mainMenu!.items.flatMap({ $0.submenu?.items ?? [] }) where !item.isHidden {
      guard let name = item.identifier?.rawValue, let key = keys[name] else { continue }
      let parts = key.split(separator: " ").map(String.init)
      item.keyEquivalent = parts.last ?? ""
      item.keyEquivalentModifierMask = NSEvent.ModifierFlags(parts.compactMap { masks[$0] })
    }
  }
  // The identifier of such a menu item is the name of an action in app.js.
  @objc func pageAction(_ i: NSMenuItem) {
    let name = i.identifier!.rawValue
    if !name.hasPrefix("zoom") { window.makeKeyAndOrderFront(nil) }
    web.evaluateJavaScript("menuAction('\(name)')")
  }
}

func menuBar(_ app: App) -> NSMenu {
  let bar = NSMenu()
  func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
    let m = NSMenu(title: title)
    items.forEach(m.addItem)
    let top = NSMenuItem()
    top.submenu = m
    bar.addItem(top)
    return m
  }
  func item(_ t: String, _ a: Selector, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command, to: AnyObject? = nil)
    -> NSMenuItem
  {
    let i = NSMenuItem(title: t, action: a, keyEquivalent: key)
    i.keyEquivalentModifierMask = mods
    i.target = to
    return i
  }
  func page(_ t: String, _ name: String, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
    let i = item(t, #selector(App.pageAction(_:)), key, mods, to: app)
    i.identifier = NSUserInterfaceItemIdentifier(name)
    return i
  }
  _ = menu("Dayfolio", [
    item("Dayfolio에 관하여", #selector(NSApplication.orderFrontStandardAboutPanel(_:))), .separator(),
    page("설정…", "settings", ","), .separator(),
    item("Dayfolio 가리기", #selector(NSApplication.hide(_:)), "h"),
    item("기타 가리기", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]), .separator(),
    item("Dayfolio 종료", #selector(NSApplication.terminate(_:)), "q"),
  ])
  _ = menu("파일", [
    page("새 프로젝트…", "projectadd", "n", [.command, .shift]), .separator(),
    page("가져오기…", "import", "i"), .separator(), page("Finder에서 일지 폴더 보기", "showroot"),
  ])
  _ = menu("편집", [
    item("실행 취소", Selector(("undo:")), "z"), item("다시 실행", Selector(("redo:")), "z", [.command, .shift]),
    .separator(),
    item("오려두기", #selector(NSText.cut(_:)), "x"), item("복사하기", #selector(NSText.copy(_:)), "c"),
    item("붙여넣기", #selector(NSText.paste(_:)), "v"), item("전체 선택", #selector(NSText.selectAll(_:)), "a"),
    .separator(), page("일지와 자료 검색…", "search", "f"),
  ])
  // The usual key of the system for the sidebar works as well.
  let side = page("사이드바", "sidebar", "s", [.command, .control])
  side.isHidden = true
  side.allowsKeyEquivalentWhenHidden = true
  let views = [
    ("연구 일지", "home"), ("연구 도우미", "assistant"), ("자료 보관함", "archive"), ("연구 통계", "stats"), ("보고서", "reports"),
    ("공동 공간", "spaces"),
  ]
  _ = menu("보기", [
    page("오늘", "today", "t"), page("전날", "dayby:-1", "\u{F702}", [.command, .option]),
    page("다음 날", "dayby:1", "\u{F703}", [.command, .option]), page("남은 할 일", "todos", "t", [.command, .shift]),
    .separator(),
  ] + views.enumerated().map { page($1.0, "view:" + $1.1, String($0 + 1)) } + [
    .separator(), page("사이드바 보기/가리기", "sidebar"), side,
    page("논문 오른쪽 패널 보기/가리기", "readerSide"), .separator(),
    page("실제 크기", "zoomReset", "0"), page("확대", "zoomIn", "+"), page("축소", "zoomOut", "-"), .separator(),
    item("전체 화면 시작", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
  ])
  NSApp.windowsMenu = menu("윈도우", [
    item("닫기", #selector(NSWindow.performClose(_:)), "w"),
    item("최소화", #selector(NSWindow.performMiniaturize(_:)), "m"), item("확대/축소", #selector(NSWindow.performZoom(_:))),
  ])
  NSApp.helpMenu = menu("도움말", [page("단축키", "shortcuts", "/")])
  return bar
}

let app = App()
NSApplication.shared.delegate = app
NSApp.mainMenu = menuBar(app)
NSApp.run()
