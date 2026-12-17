import AppKit
import Combine
import KongAISwitchCore
import Sparkle
import SwiftUI

/// Wraps Sparkle 2 so the rest of the app only sees a small observable object.
///
/// Configuration lives in Info.plist (written by `build-app.sh`): `SUFeedURL`,
/// `SUPublicEDKey`, `SUEnableAutomaticChecks`, `SUScheduledCheckInterval`.
/// Because `SUEnableAutomaticChecks` is set, Sparkle never shows its
/// "check for updates automatically?" permission prompt.
///
/// This is a menu bar (LSUIElement) app, so Sparkle's scheduled-update alert
/// would open behind other windows or never be noticed. It therefore uses
/// "gentle reminders": a scheduled find only flags `availableVersion`, which
/// the panel shows as a banner and the menu bar label shows as a badge. The
/// Install button (or Check for Updates…) then opens Sparkle's normal flow:
/// release notes, download, install, relaunch.
@MainActor
final class AppUpdater: NSObject, ObservableObject {
    /// Version Sparkle found during a background check and is waiting on the
    /// user to act on; nil when up to date or once the user has seen it.
    @Published private(set) var availableVersion: String?
    @Published private(set) var canCheckForUpdates = false

    private var controller: SPUStandardUpdaterController!
    private var cancellables: Set<AnyCancellable> = []

    override init() {
        super.init()
        // `startingUpdater: true` starts the scheduled-check timer. Delegates
        // are retained by the controller's user driver; `self` outlives it.
        controller = SPUStandardUpdaterController(
            startingUpdater: true,
            updaterDelegate: nil,
            userDriverDelegate: self
        )
        controller.updater.publisher(for: \.canCheckForUpdates)
            .receive(on: DispatchQueue.main)
            .sink { [weak self] in self?.canCheckForUpdates = $0 }
            .store(in: &cancellables)

        // Sparkle's own schedule only fires once the check interval has passed
        // since the last check, so also check shortly after every launch.
        if controller.updater.automaticallyChecksForUpdates {
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
                self?.controller.updater.checkForUpdatesInBackground()
            }
        }
    }

    /// "0.2.22" as shown in the panel.
    var currentVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "dev"
    }

    var automaticallyChecks: Bool {
        get { controller.updater.automaticallyChecksForUpdates }
        set {
            objectWillChange.send()
            controller.updater.automaticallyChecksForUpdates = newValue
        }
    }

    var automaticallyInstalls: Bool {
        get { controller.updater.automaticallyDownloadsUpdates }
        set {
            objectWillChange.send()
            controller.updater.automaticallyDownloadsUpdates = newValue
        }
    }

    /// User-initiated check (and the way to act on a pending update).
    func checkForUpdates() {
        // An LSUIElement app is never frontmost on its own; without this the
        // Sparkle window opens behind whatever the user was working in.
        NSApp.activate(ignoringOtherApps: true)
        controller.checkForUpdates(nil)
    }
}

extension AppUpdater: SPUStandardUserDriverDelegate {
    nonisolated var supportsGentleScheduledUpdateReminders: Bool { true }

    nonisolated func standardUserDriverShouldHandleShowingScheduledUpdate(
        _ update: SUAppcastItem, andInImmediateFocus immediateFocus: Bool
    ) -> Bool {
        // Only pop Sparkle's window for a scheduled find if the app is already
        // in front; otherwise leave it to the banner/badge.
        immediateFocus
    }

    nonisolated func standardUserDriverWillHandleShowingUpdate(
        _ handleShowingUpdate: Bool, forUpdate update: SUAppcastItem, state: SPUUserUpdateState
    ) {
        let version = update.displayVersionString
        Task { @MainActor in
            // A user-initiated check shows Sparkle's window right away, so
            // there is nothing left to remind them about.
            self.availableVersion = state.userInitiated ? nil : version
        }
    }

    nonisolated func standardUserDriverDidReceiveUserAttention(forUpdate update: SUAppcastItem) {
        Task { @MainActor in self.availableVersion = nil }
    }

    nonisolated func standardUserDriverWillFinishUpdateSession() {
        Task { @MainActor in self.availableVersion = nil }
    }
}

/// Footer row: current version, the check button and the auto-update toggles.
struct UpdateRow: View {
    @ObservedObject var updater: AppUpdater

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let version = updater.availableVersion {
                HStack(spacing: 6) {
                    Image(systemName: "arrow.down.circle.fill").foregroundStyle(Color.accentColor)
                    Text("Version \(version) is available")
                        .font(.system(size: 11, weight: .medium))
                    Spacer()
                    Button("Install…") { updater.checkForUpdates() }
                        .controlSize(.small)
                        .keyboardShortcut(.defaultAction)
                }
            }
            HStack(spacing: 8) {
                Text("Version \(updater.currentVersion)")
                    .font(.system(size: 10))
                    .foregroundStyle(.secondary)
                Spacer()
                Button("Check for Updates…") { updater.checkForUpdates() }
                    .controlSize(.small)
                    .disabled(!updater.canCheckForUpdates)
            }
            HStack(spacing: 12) {
                Toggle(
                    "Check automatically",
                    isOn: Binding(
                        get: { updater.automaticallyChecks },
                        set: { updater.automaticallyChecks = $0 })
                )
                .help("Look for a new version on launch and every few hours")
                Toggle(
                    "Download automatically",
                    isOn: Binding(
                        get: { updater.automaticallyInstalls },
                        set: { updater.automaticallyInstalls = $0 })
                )
                .disabled(!updater.automaticallyChecks)
                .help("Fetch updates in the background and install them when the app quits")
                Spacer()
            }
            .toggleStyle(.checkbox)
            .font(.system(size: 10))
        }
    }
}
