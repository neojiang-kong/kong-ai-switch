import Foundation

/// Auto-update configuration and helpers that do not depend on Sparkle, so the
/// check runner can exercise them without a network or the framework.
///
/// The authoritative values are written into Info.plist by `build-app.sh`
/// (`SUFeedURL`, `SUPublicEDKey`). The constants here are the expected values
/// and `UpdateConfig.validate` compares an Info.plist against them.
public enum UpdateConfig {
    public static let repo = "neojiang-kong/kong-ai-switch"

    /// Always resolves to the appcast attached to the newest GitHub release.
    public static let feedURL = "https://github.com/\(repo)/releases/latest/download/appcast.xml"

    public static let assetName = "KongAISwitch-macOS.zip"

    /// Where release `version` (e.g. "0.2.23") publishes its downloadable zip.
    public static func assetURL(version: String) -> String {
        "https://github.com/\(repo)/releases/download/v\(version)/\(assetName)"
    }

    public static func releaseNotesURL(version: String) -> String {
        "https://github.com/\(repo)/releases/tag/v\(version)"
    }

    /// Monotonic `CFBundleVersion` for a marketing version: major·10000 +
    /// minor·100 + patch (0.2.22 → 222). Sparkle compares this value, and the
    /// previous hand-numbered builds (up to 14) all sort below it.
    /// Returns nil for anything that is not `X.Y.Z` with minor/patch < 100.
    public static func buildNumber(forVersion version: String) -> Int? {
        let parts = version.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 3 else { return nil }
        let numbers = parts.compactMap { Int($0) }
        guard numbers.count == 3, numbers.allSatisfy({ $0 >= 0 }) else { return nil }
        guard numbers[1] < 100, numbers[2] < 100 else { return nil }
        return numbers[0] * 10_000 + numbers[1] * 100 + numbers[2]
    }

    /// Compare dotted numeric versions ("0.2.9" < "0.2.10"). Missing trailing
    /// components count as zero, so "1.0" == "1.0.0".
    public static func compareVersions(_ lhs: String, _ rhs: String) -> ComparisonResult {
        let a = lhs.split(separator: ".").map { Int($0) ?? 0 }
        let b = rhs.split(separator: ".").map { Int($0) ?? 0 }
        for index in 0..<max(a.count, b.count) {
            let x = index < a.count ? a[index] : 0
            let y = index < b.count ? b[index] : 0
            if x != y { return x < y ? .orderedAscending : .orderedDescending }
        }
        return .orderedSame
    }

    public static func isNewer(_ candidate: String, than installed: String) -> Bool {
        compareVersions(candidate, installed) == .orderedDescending
    }

    /// Problems with an app Info.plist's update keys; empty means it is wired
    /// up correctly. `publicKey` is the expected base64 Ed25519 public key.
    public static func validate(infoPlist: [String: Any], publicKey: String? = nil) -> [String] {
        var problems: [String] = []
        let feed = infoPlist["SUFeedURL"] as? String
        if feed == nil {
            problems.append("SUFeedURL missing")
        } else if let feed, URL(string: feed)?.scheme != "https" {
            problems.append("SUFeedURL must be https (got \(feed))")
        }
        let key = infoPlist["SUPublicEDKey"] as? String
        if key == nil || key?.isEmpty == true {
            problems.append("SUPublicEDKey missing")
        } else if let key, Data(base64Encoded: key)?.count != 32 {
            problems.append("SUPublicEDKey is not a base64 32-byte Ed25519 key")
        } else if let publicKey, key != publicKey {
            problems.append("SUPublicEDKey does not match the expected key")
        }
        if let short = infoPlist["CFBundleShortVersionString"] as? String,
            let build = infoPlist["CFBundleVersion"] as? String,
            let expected = buildNumber(forVersion: short), String(expected) != build
        {
            problems.append("CFBundleVersion \(build) does not match version \(short) (expected \(expected))")
        }
        return problems
    }
}
