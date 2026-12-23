import SwiftUI
import ReplayKit

struct ContentView: View {
    var body: some View {
        ZStack {
            LinearGradient(
                colors: [Color(red: 0.05, green: 0.06, blue: 0.09), Color(red: 0.09, green: 0.11, blue: 0.16)],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            .ignoresSafeArea()

            VStack(spacing: 28) {
                VStack(spacing: 10) {
                    Image(systemName: "cable.connector")
                        .font(.system(size: 46, weight: .semibold))
                        .foregroundStyle(.cyan)

                    Text("ELYPXSE")
                        .font(.system(size: 32, weight: .bold, design: .rounded))
                        .tracking(2)

                    Text("USB-Only Screen Share")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                .padding(.top, 24)

                VStack(alignment: .leading, spacing: 14) {
                    StepRow(number: "1", text: "Connect your iPhone to your Windows PC via USB cable.")
                    StepRow(number: "2", text: "Open ELYPXSE Screen Share on your PC.")
                    StepRow(number: "3", text: "Tap the Broadcast button below and select ELYPXSEBroadcast.")
                }
                .padding(20)
                .background(Color.white.opacity(0.06))
                .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                .overlay(
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .stroke(Color.white.opacity(0.1), lineWidth: 1)
                )

                VStack(spacing: 14) {
                    ZStack {
                        RoundedRectangle(cornerRadius: 18, style: .continuous)
                            .fill(Color.cyan.opacity(0.18))
                            .frame(width: 220, height: 68)
                            .overlay(
                                RoundedRectangle(cornerRadius: 18, style: .continuous)
                                    .stroke(Color.cyan.opacity(0.6), lineWidth: 1.5)
                            )

                        HStack(spacing: 12) {
                            BroadcastPickerRepresentable(preferredExtension: "com.elypxse.screenshare.broadcast")
                                .frame(width: 44, height: 44)
                            Text("Start / Stop Share")
                                .font(.headline)
                                .foregroundStyle(.white)
                        }
                        .allowsHitTesting(true)
                    }

                    Text("No Wi-Fi needed • Streams at native quality over USB")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Spacer()

                Text("Port 28200 • H.264 Hardware VideoToolbox")
                    .font(.caption2)
                    .foregroundStyle(.tertiary)
                    .padding(.bottom, 12)
            }
            .padding(.horizontal, 24)
        }
    }
}

private struct StepRow: View {
    let number: String
    let text: String

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Text(number)
                .font(.caption.bold())
                .frame(width: 24, height: 24)
                .background(Color.cyan.opacity(0.22))
                .foregroundStyle(.cyan)
                .clipShape(Circle())

            Text(text)
                .font(.subheadline)
                .foregroundStyle(.primary.opacity(0.9))
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

struct BroadcastPickerRepresentable: UIViewRepresentable {
    let preferredExtension: String

    func makeUIView(context: Context) -> RPSystemBroadcastPickerView {
        let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        picker.preferredExtension = preferredExtension
        picker.showsMicrophoneButton = false
        for subview in picker.subviews {
            if let button = subview as? UIButton {
                button.imageView?.tintColor = .cyan
            }
        }
        return picker
    }

    func updateUIView(_ uiView: RPSystemBroadcastPickerView, context: Context) {
        uiView.preferredExtension = preferredExtension
    }
}
