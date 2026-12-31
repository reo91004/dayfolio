// The desktop window is a WebView2 view of the page. The same executable serves that page: the
// window process runs it again with --shell and quits without taking a hosting server down with it.
package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"hash/crc32"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unsafe"

	"github.com/wailsapp/go-webview2/pkg/edge"
	"github.com/wailsapp/go-webview2/webviewloader"
	"golang.org/x/sys/windows"
)

const (
	windowName = "Dayfolio"
	// Microsoft's permanent link to the Evergreen bootstrapper, also used by windows-setup.iss.
	runtimeURL = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"

	wmSize          = 0x0005
	wmActivate      = 0x0006
	wmClose         = 0x0010
	wmEndSession    = 0x0016
	wmMove          = 0x0003
	wmMoving        = 0x0216
	wmDPIChanged    = 0x02E0
	wmAnswer        = 0x8000 // wParam: number of the close question, lParam: 1 when nothing would be lost
	wmServerExit    = 0x8001 // wParam: exit code of the --shell process
	wmEngineStopped = 0x8002 // wParam: which WebView2 process ended
)

// blockKeys stops browser shortcuts that make no sense in an app, such as reload. Editing, find and
// print stay, and the page handles zoom itself. The library cannot do this: it marks every accelerator key as unhandled.
const blockKeys = `addEventListener('keydown', e => {
  if (['F5', 'F7', 'F12'].includes(e.key) || e.ctrlKey && !e.altKey &&
    (e.shiftKey ? /^Key[CIJR]$/ : /^Key[HJLNORTU]$/).test(e.code)) e.preventDefault();
}, true)`

// Only the Windows UI check, built with the uitest tag, sets this.
var browserArgs []string

var (
	user32 = windows.NewLazySystemDLL("user32.dll")
	dwmapi = windows.NewLazySystemDLL("dwmapi.dll")
)

//go:uintptrescapes
func user(name string, a ...uintptr) uintptr {
	r, _, _ := user32.NewProc(name).Call(a...)
	return r
}

type point struct{ X, Y int32 }
type rect struct{ Left, Top, Right, Bottom int32 }
type placement struct {
	Length, Flags, ShowCmd uint32
	Min, Max               point
	Normal                 rect
}

type desktop struct {
	hwnd     uintptr
	view     *edge.Chromium
	root     string
	lock     *os.File
	exe      string
	stderr   bytes.Buffer
	ready    bool
	loaded   bool // the page has appeared, so it may hold typed text
	address  string
	question int  // number of the latest close question
	closing  bool // that question is still open
}

// showWindow runs the desktop window until the user closes it.
func showWindow(root string) bool {
	d := &desktop{root: root}
	if e := d.run(); e != nil {
		d.alert(e.Error())
		os.Exit(1)
	}
	return true
}

func (d *desktop) message(text string, flags uint32) int32 {
	t, _ := windows.UTF16PtrFromString(strings.ReplaceAll(text, "\x00", ""))
	title, _ := windows.UTF16PtrFromString(windowName)
	r, _ := windows.MessageBox(windows.HWND(d.hwnd), t, title, flags)
	return r
}

func (d *desktop) alert(text string) { d.message(text, windows.MB_OK|windows.MB_ICONERROR) }

func (d *desktop) post(message, wp, lp uintptr) { user("PostMessageW", d.hwnd, message, wp, lp) }

// class names the window after its journal folder, so that a second start finds the right one.
func (d *desktop) class() *uint16 {
	return windows.StringToUTF16Ptr(fmt.Sprintf("%s-%08x", windowName, crc32.ChecksumIEEE([]byte(d.root))))
}

// Before the other windows, also when it was minimized
func forward(h uintptr) {
	if user("IsIconic", h) != 0 {
		user("ShowWindow", h, windows.SW_RESTORE)
	}
	user("SetForegroundWindow", h)
}

func (d *desktop) run() error {
	var e error
	if d.exe, e = os.Executable(); e != nil {
		return e
	}
	if e = os.MkdirAll(d.root, 0700); e != nil {
		return e
	}
	// One window for one journal. A second start brings the first window forward.
	if d.lock, e = acquire(filepath.Join(d.root, ".window.lock")); e != nil {
		class := d.class()
		for i := 0; i < 50; i++ {
			if h := user("FindWindowW", uintptr(unsafe.Pointer(class)), 0); h != 0 {
				forward(h)
				return nil
			}
			time.Sleep(100 * time.Millisecond)
		}
		return fmt.Errorf("이미 실행 중인 Dayfolio 창을 확인하세요. %w", e)
	}
	installedVersion, e := webviewloader.GetAvailableCoreWebView2BrowserVersionString("")
	if e != nil {
		return e
	}
	if installedVersion == "" {
		if d.message("Dayfolio 창을 열려면 Microsoft Edge WebView2 런타임이 필요합니다.\n\n‘확인’을 누르면 Microsoft의 설치 파일을 내려받습니다. 설치한 뒤 Dayfolio를 다시 실행하세요.", windows.MB_OKCANCEL|windows.MB_ICONINFORMATION) == 1 {
			return opener(runtimeURL)
		}
		return nil
	}

	server := exec.Command(d.exe, "--shell")
	hideWindow(server)
	server.Stderr = &d.stderr
	// The server takes the end of this pipe, also after a crash, as the window having quit.
	if _, e = server.StdinPipe(); e != nil {
		return e
	}
	out, e := server.StdoutPipe()
	if e != nil {
		return e
	}
	if e = server.Start(); e != nil {
		return e
	}
	line, e := bufio.NewReader(out).ReadString('\n')
	if e != nil {
		return d.startError(server.Wait())
	}
	d.address = strings.TrimSpace(line)
	if e = d.create(); e != nil {
		return e
	}
	go func() {
		server.Wait()
		d.post(wmServerExit, uintptr(server.ProcessState.ExitCode()), 0)
	}()
	d.embed()
	d.view.Navigate(d.address)

	var msg struct {
		Window         uintptr
		Message        uint32
		WParam, LParam uintptr
		Time           uint32
		Point          point
		Private        uint32
	}
	for int32(user("GetMessageW", uintptr(unsafe.Pointer(&msg)), 0, 0, 0)) > 0 {
		user("TranslateMessage", uintptr(unsafe.Pointer(&msg)))
		user("DispatchMessageW", uintptr(unsafe.Pointer(&msg)))
	}
	return nil
}

// serverText is what the --shell process said, or how it ended when it said nothing.
func (d *desktop) serverText(e error) string {
	if text := strings.TrimSpace(d.stderr.String()); text != "" {
		// Drop the date and time that the log package puts in front.
		const stamp = "2006/01/02 15:04:05 "
		if len(text) > len(stamp) {
			if _, e := time.Parse(stamp, text[:len(stamp)]); e == nil {
				text = text[len(stamp):]
			}
		}
		return text
	}
	return fmt.Sprint(e)
}

func (d *desktop) startError(e error) error {
	return errors.New("Dayfolio를 시작하지 못했습니다.\n" + d.serverText(e))
}

func (d *desktop) create() error {
	var instance windows.Handle
	if e := windows.GetModuleHandleEx(0, nil, &instance); e != nil {
		return e
	}
	// Icon 1 is the one in rsrc_windows_amd64.syso. The arguments are the system's large and small icon sizes.
	icon := func(cx, cy uintptr) uintptr {
		return user("LoadImageW", uintptr(instance), 1, 1, user("GetSystemMetrics", cx), user("GetSystemMetrics", cy), 0x8000)
	}
	class := d.class()
	title, _ := windows.UTF16PtrFromString(windowName)
	wc := struct {
		Size, Style                        uint32
		Proc                               uintptr
		ClassExtra, WindowExtra            int32
		Instance, Icon, Cursor, Background uintptr
		Menu, Class                        *uint16
		SmallIcon                          uintptr
	}{
		Proc:       windows.NewCallback(d.handle),
		Instance:   uintptr(instance),
		Icon:       icon(11, 12),
		Cursor:     user("LoadCursorW", 0, 32512),
		Background: 6, // COLOR_WINDOW + 1
		Class:      class,
		SmallIcon:  icon(49, 50),
	}
	wc.Size = uint32(unsafe.Sizeof(wc))
	if user("RegisterClassExW", uintptr(unsafe.Pointer(&wc))) == 0 {
		return errors.New("창을 만들지 못했습니다")
	}
	const overlapped, anywhere = 0x00CF0000, 0x80000000
	d.hwnd = user("CreateWindowExW", 0, uintptr(unsafe.Pointer(class)), uintptr(unsafe.Pointer(title)), overlapped, anywhere, anywhere, anywhere, anywhere, 0, 0, uintptr(instance), 0)
	if d.hwnd == 0 {
		return errors.New("창을 만들지 못했습니다")
	}
	d.tint()
	d.place()
	// Needed after an update, when no click started this process.
	user("SetForegroundWindow", d.hwnd)
	return nil
}

// place restores the last position. Windows itself moves a window that would be off every screen.
func (d *desktop) place() {
	var p placement
	if b, e := os.ReadFile(filepath.Join(d.root, "window.json")); e == nil && json.Unmarshal(b, &p) == nil {
		p.Length = uint32(unsafe.Sizeof(p))
		// Closed while minimized: come back as it was before that.
		if p.ShowCmd != windows.SW_SHOWMAXIMIZED {
			if p.ShowCmd == windows.SW_SHOWMINIMIZED && p.Flags&2 != 0 {
				p.ShowCmd = windows.SW_SHOWMAXIMIZED
			} else {
				p.ShowCmd = windows.SW_SHOWNORMAL
			}
		}
		if user("SetWindowPlacement", d.hwnd, uintptr(unsafe.Pointer(&p))) != 0 {
			return
		}
	}
	var work rect
	user("SystemParametersInfoW", 0x30, 0, uintptr(unsafe.Pointer(&work)), 0)
	dpi := int32(user("GetDpiForWindow", d.hwnd))
	w, h := min(1200*dpi/96, work.Right-work.Left), min(820*dpi/96, work.Bottom-work.Top)
	x, y := work.Left+(work.Right-work.Left-w)/2, work.Top+(work.Bottom-work.Top-h)/2
	user("SetWindowPos", d.hwnd, 0, uintptr(x), uintptr(y), uintptr(w), uintptr(h), 0x14)
	user("ShowWindow", d.hwnd, windows.SW_SHOWNORMAL)
}

func (d *desktop) savePlacement() {
	p := placement{}
	p.Length = uint32(unsafe.Sizeof(p))
	if user("GetWindowPlacement", d.hwnd, uintptr(unsafe.Pointer(&p))) == 0 {
		return
	}
	b, e := json.Marshal(p)
	if e == nil {
		e = atom(filepath.Join(d.root, "window.json"), b)
	}
	if e != nil {
		d.alert("창 위치를 저장하지 못했습니다.\n" + e.Error())
	}
}

// tint gives the title bar the colours of the page's sidebar, which are light in every system theme.
// Windows 10 does not know these attributes and keeps its own title bar.
func (d *desktop) tint() {
	for attribute, colour := range map[uintptr]uint32{34: 0x00E5E6E0, 35: 0x00F8F8F6, 36: 0x00352F20} { // border, title bar, text
		dwmapi.NewProc("DwmSetWindowAttribute").Call(d.hwnd, attribute, uintptr(unsafe.Pointer(&colour)), unsafe.Sizeof(colour))
	}
}

func (d *desktop) embed() {
	v := edge.NewChromium()
	d.view = v
	v.DataPath = filepath.Join(d.root, "webview")
	v.AdditionalBrowserArgs = browserArgs
	fail := func(text string) {
		d.alert("화면 엔진을 실행하지 못했습니다. 앱을 다시 실행하세요.\n" + text)
		os.Exit(1)
	}
	v.SetErrorCallback(func(e error) { fail(e.Error()) })
	v.ProcessFailedCallback = func(_ *edge.ICoreWebView2, args *edge.ICoreWebView2ProcessFailedEventArgs) {
		// Other helper processes restart by themselves.
		kind, e := args.GetProcessFailedKind()
		if e == nil && (kind == edge.COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED || kind == edge.COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED) {
			d.post(wmEngineStopped, uintptr(kind), 0)
		}
	}
	v.NavigationCompletedCallback = func(*edge.ICoreWebView2, *edge.ICoreWebView2NavigationCompletedEventArgs) { d.loaded = true }
	// A dialog must not open inside a WebView2 callback, so the answer goes through the message queue.
	v.MessageCallback = func(m string, _ *edge.ICoreWebView2, _ *edge.ICoreWebView2WebMessageReceivedEventArgs) {
		answer, number, _ := strings.Cut(m, ":")
		n, e := strconv.Atoi(number)
		if e != nil {
			return
		}
		if answer == "zoom" {
			v.GetController().PutZoomFactor(float64(n) / 100)
			return
		}
		if answer == "raise" { // over the window that the page opened for its outline
			forward(d.hwnd)
			return
		}
		safe := uintptr(0)
		if answer == "close" {
			safe = 1
		}
		d.post(wmAnswer, uintptr(n), safe)
	}
	v.Embed(d.hwnd)

	settings, e := v.GetSettings()
	if e == nil {
		e = errors.Join(settings.PutAreDevToolsEnabled(false), settings.PutIsStatusBarEnabled(false), settings.PutIsZoomControlEnabled(false))
	}
	if e != nil {
		fail(e.Error())
	}
	// The library turns this off. Without it the page keeps its first scale on another monitor.
	if c := v.GetController().GetICoreWebView2Controller3(); c != nil {
		if e = c.PutShouldDetectMonitorScaleChanges(true); e != nil {
			fail(e.Error())
		}
	}
	// The page opens links and downloads through the app when it sees this name.
	v.Init("Object.defineProperty(navigator,'userAgent',{value:navigator.userAgent+' DayfolioApp'})")
	v.Init(blockKeys)
	d.ready = true
	v.Resize()
	d.focus()
}

func (d *desktop) focus() {
	if d.ready && user("IsIconic", d.hwnd) == 0 {
		// Fails harmlessly while the window is hidden.
		d.view.GetController().MoveFocus(edge.COREWEBVIEW2_MOVE_FOCUS_REASON_PROGRAMMATIC)
	}
}

func (d *desktop) quit() {
	d.savePlacement()
	os.Exit(0)
}

// close asks the page to save first. It may say no, or not answer at all.
func (d *desktop) close() {
	if !d.ready {
		d.quit()
	}
	if d.closing {
		return
	}
	d.closing = true
	d.question++
	n := d.question
	d.view.Eval(fmt.Sprintf("Promise.resolve().then(()=>window.readyToClose()).then(ok=>ok?'close':'ask',()=>'ask').then(a=>window.chrome.webview.postMessage(a+':%d'))", n))
	time.AfterFunc(5*time.Second, func() { d.post(wmAnswer, uintptr(n), 0) })
}

func (d *desktop) answer(n int, safe bool) {
	if !d.closing || n != d.question {
		return
	}
	// A late timer must not open a second dialog while this one is up.
	d.question++
	if !safe {
		if user("IsIconic", d.hwnd) != 0 {
			user("ShowWindow", d.hwnd, windows.SW_RESTORE)
		}
		const idYes = 6
		if d.message("저장되지 않았거나 아직 공유하지 않은 내용이 있을 수 있습니다.\n그래도 닫을까요?", windows.MB_YESNO|windows.MB_ICONWARNING|windows.MB_DEFBUTTON2) != idYes {
			d.closing = false
			return
		}
	}
	d.quit()
}

func (d *desktop) handle(hwnd, message, wp, lp uintptr) uintptr {
	// Messages sent while the window is being created arrive before d.hwnd is set.
	if hwnd != d.hwnd {
		return user("DefWindowProcW", hwnd, message, wp, lp)
	}
	switch message {
	case wmClose:
		d.close()
		return 0
	case wmAnswer:
		d.answer(int(wp), lp == 1)
		return 0
	case wmEngineStopped:
		// The page is gone with its process, and whatever was typed into it.
		if wp == edge.COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED && d.loaded {
			d.alert("화면이 예기치 않게 멈췄습니다. 다시 불러옵니다.")
			d.view.Navigate(d.address)
			return 0
		}
		d.ready = false // the view must not be called while the message is up
		d.alert("화면 엔진이 멈췄습니다. 앱을 다시 실행하세요. 저장한 일지는 그대로 있습니다.")
		os.Exit(1)
	case wmServerExit:
		switch int(wp) {
		case 0: // Another copy, such as a hosting one, already serves the page.
		case exitRestart:
			// An update replaced the program. The new window needs the lock.
			d.savePlacement()
			d.lock.Close()
			// Lets the new window come to the front (ASFW_ANY).
			user("AllowSetForegroundWindow", 0xFFFFFFFF)
			if e := start(d.exe); e != nil {
				d.alert(e.Error())
				os.Exit(1)
			}
			os.Exit(0)
		default:
			e := fmt.Errorf("종료 코드 %d", int32(wp))
			if !d.loaded {
				d.alert(d.startError(e).Error())
				os.Exit(1)
			}
			// The window stays, so that what was typed can be copied. The page cannot save any
			// more, so closing it asks first.
			d.alert("Dayfolio가 멈췄습니다. 입력 중이던 내용을 복사한 뒤 앱을 다시 실행하세요. 저장한 일지는 그대로 있습니다.\n\n" + d.serverText(e))
		}
		return 0
	case wmSize:
		if d.ready {
			const minimized = 1
			// A hidden view stops drawing, and the page saves when it is hidden.
			d.view.GetController().PutIsVisible(wp != minimized)
			if wp != minimized {
				d.view.Resize()
			}
		}
	case wmMove, wmMoving:
		if d.ready {
			d.view.NotifyParentWindowPositionChanged()
		}
	case wmActivate:
		if wp&0xffff != 0 {
			d.focus()
			return 0
		}
	case wmDPIChanged:
		// lParam points to the suggested rectangle. Reading it through &lp keeps go vet quiet.
		r := *(**rect)(unsafe.Pointer(&lp))
		user("SetWindowPos", hwnd, 0, uintptr(r.Left), uintptr(r.Top), uintptr(r.Right-r.Left), uintptr(r.Bottom-r.Top), 0x14)
		return 0
	case wmEndSession:
		if wp != 0 {
			d.savePlacement()
		}
	}
	return user("DefWindowProcW", hwnd, message, wp, lp)
}
