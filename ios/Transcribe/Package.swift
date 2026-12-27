// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "Transcribe",
    products: [.library(name: "CTranscribe", targets: ["CTranscribe"])],
    targets: [
        .binaryTarget(
            name: "CTranscribe",
            url: "https://github.com/handy-computer/transcribe.cpp/releases/download/v0.6.0/TranscribeCpp.xcframework.zip",
            checksum: "f28118bb9223a5165319fff039af5ba0c8d645b55840ea9644c7d9ca88363ccd"
        )
    ]
)
