import AppKit
import WebKit

final class AlbumWindow: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKDownloadDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var server: Process?
    private var serverOrigin: URL?

    func applicationDidFinishLaunching(_ notification: Notification) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.allowsMagnification = true
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 980, height: 690),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Vibe Album"
        window.minSize = NSSize(width: 360, height: 420)
        installWindowMaterial()
        window.center()
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        if let argument = CommandLine.arguments.dropFirst().first, let url = URL(string: argument) {
            load(url)
        } else {
            startServer()
        }
    }

    private func installWindowMaterial() {
        // WebKit on macOS has no public equivalent of the iOS isOpaque flag.
        // Keep the ordinary web background when the WebKit setter is absent.
        guard webView.responds(to: NSSelectorFromString("_setDrawsBackground:")) else {
            window.contentView = webView
            return
        }
        webView.setValue(false, forKey: "drawsBackground")
        if #available(macOS 12, *) { webView.underPageBackgroundColor = .clear }
        webView.configuration.userContentController.addUserScript(WKUserScript(
            source: "document.documentElement.classList.add('native')",
            injectionTime: .atDocumentEnd, forMainFrameOnly: true))

        window.isOpaque = false
        window.backgroundColor = .clear
        window.titlebarAppearsTransparent = true
        let material = NSVisualEffectView(frame: window.contentView!.bounds)
        material.material = .underWindowBackground
        material.blendingMode = .behindWindow
        window.contentView = material
        webView.frame = material.bounds
        webView.autoresizingMask = [.width, .height]
        #if compiler(>=6.2)
        if #available(macOS 26, *) {
            let glass = NSGlassEffectView(frame: material.bounds)
            glass.autoresizingMask = [.width, .height]
            glass.cornerRadius = 24
            glass.contentView = webView
            material.addSubview(glass)
            return
        }
        #endif
        material.addSubview(webView)
    }

    private func load(_ url: URL) {
        guard url.scheme == "http", url.host == "127.0.0.1", url.port != nil else {
            showError("相册只能连接本机服务。")
            return
        }
        serverOrigin = url
        webView.load(URLRequest(url: url))
    }

    private func startServer() {
        let appRoot = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
        let path = appRoot.appendingPathComponent("src/desktop.mjs").path
        let candidates = ["/opt/homebrew/bin/node", "/usr/local/bin/node"] +
            (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map { String($0) + "/node" }
        guard let node = candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
            showError("请安装 Node.js 22 或更新版本，然后重新打开 Vibe Album。")
            return
        }
        let process = Process()
        let stdout = Pipe()
        process.executableURL = URL(fileURLWithPath: node)
        process.arguments = [path, "--no-open"]
        process.standardOutput = stdout
        process.terminationHandler = { [weak self] result in
            if result.terminationStatus != 0 {
                DispatchQueue.main.async { self?.showError("相册服务启动失败。请在终端运行 npm start 查看原因。") }
            }
        }
        stdout.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            guard let line = String(data: data, encoding: .utf8),
                  let url = URL(string: line.trimmingCharacters(in: .whitespacesAndNewlines)),
                  url.host == "127.0.0.1" else { return }
            handle.readabilityHandler = nil
            DispatchQueue.main.async { self?.load(url) }
        }
        do {
            try process.run()
            server = process
        } catch {
            stdout.fileHandleForReading.readabilityHandler = nil
            showError("无法启动本地服务。")
        }
    }

    private func showError(_ message: String) {
        let alert = NSAlert()
        alert.messageText = "Vibe Album"
        alert.informativeText = message
        alert.beginSheetModal(for: window)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationWillTerminate(_ notification: Notification) {
        if server?.isRunning == true { server?.terminate() }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let target = action.request.url
        if action.shouldPerformDownload && (target?.scheme == "blob" || target?.host == serverOrigin?.host) {
            decisionHandler(.download)
        } else if let target, target.host == serverOrigin?.host, target.scheme == serverOrigin?.scheme,
                  target.port == serverOrigin?.port {
            decisionHandler(.allow)
        } else {
            decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                  suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.beginSheetModal(for: window) { result in
            completionHandler(result == .OK ? panel.url : nil)
        }
    }
}

let app = NSApplication.shared
let delegate = AlbumWindow()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
