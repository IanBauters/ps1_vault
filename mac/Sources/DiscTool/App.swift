// PS1 Disc Tool: rip PS1 discs and burn backups, on a Mac. Test version.
import SwiftUI
import AppKit

@main
struct DiscToolApp: App {
    @StateObject private var model = Model()
    init() {
        // a plain app run from the command line still gets a window and a Dock icon
        NSApplication.shared.setActivationPolicy(.regular)
    }
    var body: some Scene {
        WindowGroup("PS1 Disc Tool") {
            ContentView().environmentObject(model).frame(minWidth: 720, minHeight: 560)
        }
        .windowResizability(.contentMinSize)
        .commands { CommandGroup(replacing: .newItem) {} }
    }
}

enum Mode: String, CaseIterable, Identifiable {
    case rip = "Rip", burn = "Burn"
    var id: String { rawValue }
}

struct ContentView: View {
    @EnvironmentObject var m: Model
    @State private var mode: Mode = .rip

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            DriveHeader()
            Picker("", selection: $mode) {
                ForEach(Mode.allCases) { Text($0.rawValue).tag($0) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .frame(width: 220)
            .disabled(m.running != nil)

            Group {
                if mode == .rip { RipPanel() } else { BurnPanel() }
            }

            if m.running != nil || m.outcome != nil || m.unfinished != nil { StatusPanel() }
            LogPanel()
        }
        .padding(20)
    }
}

struct DriveHeader: View {
    @EnvironmentObject var m: Model
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "opticaldiscdrive")
                .font(.system(size: 26, weight: .light))
                .foregroundStyle(.secondary)
                .frame(width: 34)
            VStack(alignment: .leading, spacing: 2) {
                Text(m.drive?.name.isEmpty == false ? m.drive!.name : "No drive found")
                    .font(.headline)
                Text(discLine).font(.subheadline).foregroundStyle(.secondary)
            }
            Spacer()
            if m.drive?.discType.isEmpty == false {
                Button { m.eject() } label: { Label("Eject", systemImage: "eject") }
                    .disabled(m.running != nil)
            }
        }
    }
    var discLine: String {
        guard let d = m.drive else { return "Connect the drive by USB" }
        if d.discType.isEmpty { return "No disc in the drive" }
        return d.blank ? "Blank \(d.discType), ready to burn" : "\(d.discType) in the drive\(d.bsdName.map { " (\($0))" } ?? "")"
    }
}

struct RipPanel: View {
    @EnvironmentObject var m: Model
    var body: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("Name").frame(width: 70, alignment: .leading)
                    TextField("Game name", text: $m.ripName).textFieldStyle(.roundedBorder)
                }
                HStack {
                    Text("Save in").frame(width: 70, alignment: .leading)
                    Text(m.ripFolder.path).lineLimit(1).truncationMode(.middle).foregroundStyle(.secondary)
                    Spacer()
                    Button("Choose…") { m.chooseRipFolder() }
                }
                HStack {
                    Text("Reads every sector exactly, corrects the drive's offset and keeps the music tracks.")
                        .font(.callout).foregroundStyle(.secondary)
                    Spacer()
                    if m.running == .rip || m.running == .test { Button("Stop") { m.stop() } }
                    else {
                        Button("Test drive") { m.testDrive() }.disabled(!m.canRip)
                        Button("Rip disc") { m.rip() }.keyboardShortcut(.defaultAction).disabled(!m.canRip)
                    }
                }
            }
            .padding(6)
        }
    }
}

struct BurnPanel: View {
    @EnvironmentObject var m: Model
    var body: some View {
        GroupBox {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Text("Game").frame(width: 70, alignment: .leading)
                    Text(m.cueFile?.lastPathComponent ?? "No .cue file chosen").lineLimit(1).truncationMode(.middle).foregroundStyle(m.cueFile == nil ? .secondary : .primary)
                    Spacer()
                    Button("Choose…") { m.chooseCue() }
                }
                HStack {
                    Text("Speed").frame(width: 70, alignment: .leading)
                    Picker("", selection: $m.speed) {
                        Text("4×").tag(4); Text("8×").tag(8); Text("16×").tag(16); Text("Fastest").tag(0)
                    }
                    .pickerStyle(.segmented).labelsHidden().frame(width: 260)
                    Spacer()
                }
                Toggle("Test only (the drive goes through it without burning)", isOn: $m.simulate)
                Toggle("Read the disc back afterwards and compare it", isOn: $m.checkAfter).disabled(m.simulate)
                HStack {
                    Text("8× is the safe choice for an original PlayStation.").font(.callout).foregroundStyle(.secondary)
                    Spacer()
                    if m.running == .burn || m.running == .check { Button("Stop") { m.stop() } }
                    else { Button(m.simulate ? "Test burn" : "Burn disc") { m.burn() }.keyboardShortcut(.defaultAction).disabled(!m.canBurn) }
                }
                if m.cueFile != nil && !(m.drive?.blank ?? false) {
                    Text("Put a blank CD-R in the drive.").font(.callout).foregroundStyle(.orange)
                }
            }
            .padding(6)
        }
    }
}

struct StatusPanel: View {
    @EnvironmentObject var m: Model
    @State private var confirmFinish = false
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let kind = m.running {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small)
                    Text(kind == .test ? "Testing the drive…" : kind == .rip ? "Ripping…" : kind == .burn ? (m.simulate ? "Test burning…" : "Burning…") : "Checking the burned disc…").font(.headline)
                }
                if !m.progress.isEmpty { Text(m.progress).font(.system(.callout, design: .monospaced)).foregroundStyle(.secondary).lineLimit(1) }
            } else if let o = m.outcome {
                Label(o, systemImage: m.outcomeGood ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                    .foregroundStyle(m.outcomeGood ? .green : .orange).font(.headline)
            }
            if !m.tracks.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(m.tracks) { t in
                        Text("\(t.name)   \(t.sha1)").font(.system(.caption, design: .monospaced)).textSelection(.enabled)
                    }
                }
            }
            if !m.findings.isEmpty && m.running == nil {
                DisclosureGroup("What redumper noticed (\(m.findings.count))") {
                    ScrollView { Text(m.findings.joined(separator: "\n")).font(.system(.caption, design: .monospaced)).frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled) }
                        .frame(maxHeight: 120)
                }
            }
            if m.running == nil, let u = m.unfinished {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Unfinished rip: \(u.name)").font(.subheadline.weight(.semibold))
                    Text("Everything else is saved. Clean the disc (straight lines from the centre outwards), put it back, and retry only the sectors that failed. That takes minutes, not hours.")
                        .font(.callout).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    HStack {
                        Button("Retry bad sectors") { m.retryBadSectors() }.keyboardShortcut(.defaultAction).disabled(m.drive?.bsdName == nil)
                        Button("Finish anyway…") { confirmFinish = true }
                        Spacer()
                        Button("Forget it") { m.unfinished = nil }.buttonStyle(.link)
                    }
                }
                .padding(10)
                .background(RoundedRectangle(cornerRadius: 8).fill(Color.orange.opacity(0.08)))
                .alert("Finish with unreadable sectors?", isPresented: $confirmFinish) {
                    Button("Finish anyway", role: .destructive) { m.finishAnyway() }
                    Button("Cancel", role: .cancel) {}
                } message: {
                    Text("The sectors that couldn't be read are left empty. The game may still play, or it may freeze where they're needed. The vault will show this copy as not verified.")
                }
            }
            if m.running == nil {
                HStack {
                    Button("Save report to Desktop") { m.saveReport() }
                    Button("Copy report") { m.copyReport() }
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 10).fill(Color(nsColor: .controlBackgroundColor)))
    }
}

struct LogPanel: View {
    @EnvironmentObject var m: Model
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 1) {
                    ForEach(Array(m.log.suffix(800).enumerated()), id: \.offset) { i, line in
                        Text(line).font(.system(size: 11, design: .monospaced)).foregroundStyle(.secondary).id(i)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .textSelection(.enabled)
                .padding(8)
            }
            .background(RoundedRectangle(cornerRadius: 8).fill(Color(nsColor: .textBackgroundColor)))
            .onChange(of: m.log.count) { _ in
                proxy.scrollTo(min(m.log.count, 800) - 1, anchor: .bottom)
            }
        }
    }
}
