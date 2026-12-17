// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "KongAISwitch",
    platforms: [.macOS(.v13)],
    dependencies: [
        // Auto-update. Pinned to a 2.x release; resolves to Sparkle's prebuilt
        // xcframework (a binaryTarget), so no Xcode is needed to build it.
        .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.11.0"),
    ],
    targets: [
        // All logic lives here so it can be exercised by a plain executable.
        // `swift test` needs XCTest, which ships inside Xcode.app; this machine
        // has Command Line Tools only, so the check runner below stands in for it.
        .target(name: "KongAISwitchCore", path: "Sources/KongAISwitchCore"),

        // The menu bar app.
        .executableTarget(
            name: "KongAISwitch",
            dependencies: [
                "KongAISwitchCore",
                .product(name: "Sparkle", package: "Sparkle"),
            ],
            path: "Sources/KongAISwitch",
            resources: [.process("Resources")]
        ),

        // Self-checking executable: `swift run KongAISwitchChecks`.
        .executableTarget(
            name: "KongAISwitchChecks",
            dependencies: ["KongAISwitchCore"],
            path: "Sources/KongAISwitchChecks"
        ),
    ]
)
