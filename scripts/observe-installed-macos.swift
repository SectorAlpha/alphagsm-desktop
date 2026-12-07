// Observe only the installed process's own window. Vision reads the rendered UI.
import AppKit
import CoreGraphics
import Foundation
import Vision

struct ObservationError: LocalizedError {
    let errorDescription: String?
    init(_ message: String) { errorDescription = message }
}

func observe() throws {
    let args = CommandLine.arguments
    guard args.count == 4, let owner = Int32(args[1]) else {
        throw ObservationError("Expected the installed PID, executable and temporary screenshot path")
    }
    let executable = URL(fileURLWithPath: args[2]).resolvingSymlinksInPath()
    let captureFile = URL(fileURLWithPath: args[3])
    let deadline = Date().addingTimeInterval(75)
    var last = "Waiting for the installed app to register with WindowServer"
    while Date() < deadline {
        guard kill(owner, 0) == 0 else { throw ObservationError("Installed process exited") }
        if let app = NSRunningApplication(processIdentifier: owner), app.isFinishedLaunching,
           app.executableURL?.resolvingSymlinksInPath().path == executable.path {
            let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                                     kCGNullWindowID) as? [[String: Any]] ?? []
            for window in windows {
                guard window[kCGWindowOwnerPID as String] as? Int32 == owner,
                      window[kCGWindowLayer as String] as? Int == 0,
                      let id = window[kCGWindowNumber as String] as? Int,
                      let bounds = window[kCGWindowBounds as String] as? [String: Double],
                      (bounds["Width"] ?? 0) >= 500, (bounds["Height"] ?? 0) >= 350 else { continue }
                let capture = Process()
                capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
                capture.arguments = ["-x", "-o", "-l", String(id), captureFile.path]
                try capture.run()
                capture.waitUntilExit()
                guard capture.terminationStatus == 0 else {
                    throw ObservationError("Could not capture the installed window; check the runner GUI and Screen Recording access")
                }
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                request.recognitionLanguages = ["en-US"]
                try VNImageRequestHandler(url: captureFile).perform([request])
                let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
                let text = lines.joined(separator: " ").lowercased()
                last = "Observed an owned window but its Server Library and Browse games content was not ready"
                if text.contains("server library"), text.contains("browse games") {
                    let result: [String: Any] = ["pid": owner, "executable": executable.path, "windowId": id,
                        "heading": "Server Library", "navigation": "Browse games", "bounds": bounds]
                    let output = try JSONSerialization.data(withJSONObject: result)
                    FileHandle.standardOutput.write(output)
                    return
                }
            }
        }
        Thread.sleep(forTimeInterval: 0.5)
    }
    throw ObservationError(last)
}

do { try observe() } catch {
    FileHandle.standardError.write(Data("\(error.localizedDescription)\n".utf8))
    exit(1)
}
