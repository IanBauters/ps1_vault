// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "DiscTool",
    platforms: [.macOS(.v13)],
    targets: [
        .executableTarget(name: "DiscTool", path: "Sources/DiscTool")
    ]
)
