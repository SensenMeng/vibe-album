import AppKit
import Foundation

struct CodexStartupTrace {
    private let folders: [URL]
    private let pid: pid_t
    private let launched: Date
    private var offsets: [URL: UInt64] = [:]
    private var partial: [URL: Data] = [:]
    private(set) var hostReady = false
    private(set) var rendererReady = false
    private(set) var failed = false
    private(set) var route: String?

    init(logRoot: URL, launchDate: Date, pid: pid_t) {
        let date = DateFormatter()
        date.locale = Locale(identifier: "en_US_POSIX")
        date.dateFormat = "yyyy/MM/dd"
        let calendarDay = date.string(from: launchDate)
        date.timeZone = TimeZone(secondsFromGMT: 0)
        let utcDay = date.string(from: launchDate)
        folders = Set([calendarDay, utcDay]).map { logRoot.appendingPathComponent($0) }
        self.pid = pid
        launched = launchDate
    }

    var ready: Bool { hostReady && rendererReady && !failed }

    mutating func update() {
        for folder in folders {
            let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
            for file in files.sorted(by: { $0.lastPathComponent < $1.lastPathComponent })
                where file.lastPathComponent.hasPrefix("codex-desktop-") &&
                      file.lastPathComponent.contains("-\(pid)-t0-") && file.pathExtension == "log" {
                read(file)
            }
        }
    }

    private mutating func read(_ file: URL) {
        if offsets[file] == nil,
           let created = try? file.resourceValues(forKeys: [.creationDateKey]).creationDate,
           created < launched.addingTimeInterval(-3) { return }
        guard let handle = try? FileHandle(forReadingFrom: file) else { return }
        defer { try? handle.close() }
        do {
            try handle.seek(toOffset: offsets[file] ?? 0)
            var data = partial[file] ?? Data()
            guard let chunk = try handle.read(upToCount: 256 * 1024), !chunk.isEmpty else { return }
            offsets[file] = try handle.offset()
            data.append(chunk)
            var start = data.startIndex
            for newline in data.indices where data[newline] == 10 {
                let line = String(decoding: data[start..<newline], as: UTF8.self)
                start = newline + 1
                if line.contains("Desktop bootstrap failed to start the main app") { failed = true }
                if line.contains("[startup]"), line.contains("Host startup critical-path phases completed") { hostReady = true }
                if line.contains("[startup][renderer] app routes mounted") { rendererReady = true }
                if line.contains("received browser sidebar owner sync"),
                   let path = line.range(of: " ownerRoutePath=") {
                    route = line[path.upperBound...].split(separator: " ").first.map(String.init)
                }
            }
            partial[file] = Data(data[start...])
        } catch { return }
    }
}

@MainActor
final class CodexAutoStart {
    private let workspace = NSWorkspace.shared
    private let appURL: URL
    private let bundleID: String
    private let directory: URL
    private let profile: URL
    private let logRoot: URL
    private let testHome: String?
    private let node: URL
    private let lockTime: URL
    private let rememberedThread: URL
    private var restartingPID: pid_t?
    private var bridge: (pid: pid_t, process: Process)?
    private var appsObserver: NSKeyValueObservation?
    private var running: [pid_t: NSRunningApplication] = [:]
    private var pending: [pid_t: Task<Void, Never>] = [:]
    private var stopping = false

    init(directory: URL, profile: URL, logRoot: URL, appURL: URL, bundleID: String, testHome: String?, node: URL) {
        self.directory = directory
        self.profile = profile
        self.logRoot = logRoot
        self.appURL = appURL.resolvingSymlinksInPath().standardizedFileURL
        self.bundleID = bundleID
        self.testHome = testHome
        self.node = node
        self.lockTime = directory.appendingPathComponent("last-restart")
        self.rememberedThread = directory.appendingPathComponent("last-codex-thread")
    }

    private func log(_ message: String) {
        FileHandle.standardOutput.write(Data("\(ISO8601DateFormatter().string(from: Date())) \(message)\n".utf8))
    }

    private func isCodex(_ app: NSRunningApplication) -> Bool {
        app.bundleIdentifier == bundleID &&
            app.bundleURL?.resolvingSymlinksInPath().standardizedFileURL.path == appURL.path
    }

    private func owner(of profile: URL) -> pid_t? {
        let marker = profile.appendingPathComponent("SingletonLock").path
        guard let link = try? FileManager.default.destinationOfSymbolicLink(atPath: marker),
              let pid = link.split(separator: "-").last.flatMap({ pid_t($0) }),
              pid > 1, processExists(pid) else { return nil }
        return pid
    }

    private func processExists(_ pid: pid_t) -> Bool {
        kill(pid, 0) == 0 || errno != ESRCH
    }

    private func arguments(for pid: pid_t) -> String? {
        let cmd = Process()
        let output = Pipe()
        cmd.executableURL = URL(fileURLWithPath: "/bin/ps")
        cmd.arguments = ["-p", String(pid), "-o", "command="]
        cmd.standardOutput = output
        cmd.standardError = FileHandle.nullDevice
        do { try cmd.run() } catch { return nil }
        cmd.waitUntilExit()
        guard cmd.terminationStatus == 0 else { return nil }
        return String(data: output.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8)
    }

    private func launchInfo(_ app: NSRunningApplication) -> (debugPort: Bool, debugPipe: Bool)? {
        guard !app.isTerminated, owner(of: profile) == app.processIdentifier,
              let args = arguments(for: app.processIdentifier),
              let executable = app.executableURL?.path,
              args.hasPrefix(executable) else { return nil }
        return (args.contains("--remote-debugging-port"), args.contains("--remote-debugging-pipe"))
    }

    func start() {
        appsObserver = workspace.observe(\.runningApplications, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.updateRunningApps(canRestart: true) }
        }
        // Agents can be installed while someone has an existing session open.
        updateRunningApps(canRestart: false)
        log("watching")
    }

    private func updateRunningApps(canRestart: Bool) {
        let previous = running
        running = Dictionary(uniqueKeysWithValues: workspace.runningApplications.filter(isCodex).map {
            ($0.processIdentifier, $0)
        })
        for pid in previous.keys where running[pid] == nil { didQuit(pid) }
        for (pid, app) in running where previous[pid] == nil { consider(app, canRestart: canRestart) }
    }

    private func consider(_ app: NSRunningApplication, canRestart: Bool, waitForProfile: Bool = false) {
        let pid = app.processIdentifier
        guard !stopping, isCodex(app), pending[pid] == nil else { return }
        pending[pid] = Task { @MainActor in
            defer { pending.removeValue(forKey: pid) }
            if canRestart || waitForProfile {
                // The workspace notification can precede Electron's profile lock.
                try? await Task.sleep(for: .milliseconds(1200))
                for _ in 0..<22 where !Task.isCancelled && !app.isTerminated && owner(of: profile) == nil {
                    try? await Task.sleep(for: .milliseconds(250))
                }
            }
            guard !Task.isCancelled else { return }
            guard let info = launchInfo(app) else {
                log("profile-owner-unconfirmed pid=\(pid)")
                return
            }
            if info.debugPort {
                startBridge(for: pid)
            } else if canRestart, !info.debugPipe, restartingPID == nil {
                await restartIfCold(app)
            } else {
                log("untouched pid=\(pid)")
            }
        }
    }

    private func restartIfCold(_ app: NSRunningApplication) async {
        let pid = app.processIdentifier
        guard let date = app.launchDate,
              Date().timeIntervalSince(date) < 10,
              !app.isTerminated else {
            log("cold-start-unconfirmed pid=\(pid)")
            return
        }
        restartingPID = pid
        defer { restartingPID = nil }
        guard let ready = await waitForStartup(app, date: date) else { return }
        guard !stopping, !Task.isCancelled, !app.isTerminated, owner(of: profile) == pid else { return }
        let previousThread: UUID?
        if let path = ready.route, path.hasPrefix("/local/") {
            previousThread = UUID(uuidString: String(path.dropFirst("/local/".count)))
        } else if ready.route == "/" {
            previousThread = (try? String(contentsOf: rememberedThread, encoding: .utf8))
                .flatMap { UUID(uuidString: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
        } else {
            log("restart-skipped-route-unconfirmed pid=\(pid)")
            return
        }
        if let stamp = try? String(contentsOf: lockTime, encoding: .utf8),
           let time = TimeInterval(stamp), Date().timeIntervalSince1970 - time < 60 {
            log("cooldown pid=\(pid)")
            return
        }
        do {
            try String(Date().timeIntervalSince1970).write(to: lockTime, atomically: true, encoding: .utf8)
        } catch {
            log("restart skipped: could not record attempt")
            return
        }
        log("requesting-graceful-restart pid=\(pid)")
        guard app.terminate() else { log("quit-request-rejected pid=\(pid)"); return }
        for _ in 0..<48 {
            guard !Task.isCancelled else { return }
            if !processExists(pid) && owner(of: profile) != pid { break }
            try? await Task.sleep(for: .milliseconds(250))
        }
        guard !Task.isCancelled, !processExists(pid), owner(of: profile) == nil else {
            log("quit-not-confirmed-or-another-instance-started pid=\(pid)")
            return
        }
        let configuration = NSWorkspace.OpenConfiguration()
        configuration.activates = true
        configuration.arguments = ["--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0"]
        if let testHome {
            configuration.createsNewApplicationInstance = true
            configuration.arguments.append("--user-data-dir=\(profile.path)")
            configuration.environment = ["CODEX_HOME": testHome, "CODEX_ELECTRON_USER_DATA_PATH": profile.path]
        }
        do {
            let reopened = try await workspace.openApplication(at: appURL, configuration: configuration)
            log("reopened old=\(pid) new=\(reopened.processIdentifier)")
            consider(reopened, canRestart: false, waitForProfile: true)
            if let previousThread, let reopenedDate = reopened.launchDate,
               let openTrace = await waitForStartup(reopened, date: reopenedDate), openTrace.route == "/",
               !stopping, !Task.isCancelled, owner(of: profile) == reopened.processIdentifier,
               let url = URL(string: "codex://threads/" + previousThread.uuidString.lowercased()) {
                if workspace.open(url) { log("requested-previous-thread pid=\(reopened.processIdentifier)") }
                else { log("previous-thread-open-failed pid=\(reopened.processIdentifier)") }
            }
        } catch {
            log("reopen-failed pid=\(pid) error=\(error.localizedDescription)")
        }
    }

    private func waitForStartup(_ app: NSRunningApplication, date: Date) async -> CodexStartupTrace? {
        let pid = app.processIdentifier
        var trace = CodexStartupTrace(logRoot: logRoot, launchDate: date, pid: pid)
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: .seconds(22))
        while clock.now < deadline && !Task.isCancelled && !app.isTerminated {
            trace.update()
            if trace.failed { log("startup-failed pid=\(pid)"); return nil }
            if app.isFinishedLaunching && trace.ready && trace.route != nil {
                log("startup-ready pid=\(pid)")
                return trace
            }
            try? await Task.sleep(for: .milliseconds(250))
        }
        if !Task.isCancelled { log("startup-unconfirmed pid=\(pid)") }
        return nil
    }

    private func startBridge(for pid: pid_t) {
        guard !stopping, owner(of: profile) == pid, bridge?.pid != pid else { return }
        bridge?.process.terminate()
        let child = Process()
        child.executableURL = node
        child.arguments = [directory.appendingPathComponent("src/codex-composer.mjs").path,
                           "--profile", profile.path, "--wait", "--verify", "--remember", rememberedThread.path]
        if let testHome {
            child.environment = ProcessInfo.processInfo.environment.merging(["CODEX_HOME":testHome]) { _,test in test }
        }
        child.standardInput = FileHandle.nullDevice
        child.terminationHandler = { [weak self] process in
            DispatchQueue.main.async {
                guard let self, self.bridge?.process === process else { return }
                self.bridge = nil
                self.log("bridge-stopped pid=\(pid) exit=\(process.terminationStatus)")
            }
        }
        do {
            try child.run()
            bridge = (pid, child)
            log("bridge-started pid=\(pid)")
        } catch { log("bridge-failed pid=\(pid) error=\(error.localizedDescription)") }
    }

    private func didQuit(_ pid: pid_t) {
        if restartingPID != pid { pending[pid]?.cancel() }
        if let current = bridge, current.pid == pid {
            bridge = nil
            current.process.terminate()
        }
    }

    func stop() {
        stopping = true
        for task in pending.values { task.cancel() }
        appsObserver?.invalidate()
        if let process = bridge?.process, process.isRunning { process.terminate() }
    }
}

@main
struct Program {
    @MainActor static func main() {
        let args = CommandLine.arguments
        let home = FileManager.default.homeDirectoryForCurrentUser
#if AUTOSTART_FIXTURE
        guard args.count == 6 else { exit(64) }
        let profile = URL(fileURLWithPath: args[3])
        let appURL = URL(fileURLWithPath: args[5], isDirectory: true)
        let bundleID = "local.vibe-album.autostart-fixture"
        let testHome: String? = args[4]
        let logRoot = profile.appendingPathComponent("logs")
#else
        guard args.count == 3 else {
            FileHandle.standardError.write(Data("Usage: CodexAutoStart INSTALL_DIRECTORY NODE_BINARY\n".utf8))
            exit(64)
        }
        let profile = home.appendingPathComponent("Library/Application Support/Codex")
        let appURL = URL(fileURLWithPath: "/Applications/ChatGPT.app", isDirectory: true)
        let bundleID = "com.openai.codex"
        let testHome: String? = nil
        let logRoot = home.appendingPathComponent("Library/Logs/com.openai.codex")
#endif
        let service = CodexAutoStart(directory: URL(fileURLWithPath: args[1]), profile: profile,
                                     logRoot: logRoot, appURL: appURL, bundleID: bundleID, testHome: testHome,
                                     node: URL(fileURLWithPath: args[2]))
        signal(SIGTERM, SIG_IGN)
        signal(SIGINT, SIG_IGN)
        let signals = [SIGTERM,SIGINT].map { number in
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler {
                service.stop()
                exit(0)
            }
            source.resume()
            return source
        }
        service.start()
        RunLoop.main.run()
        withExtendedLifetime(signals) {}
    }
}
