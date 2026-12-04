import SwiftUI

/// The "glass" design tokens from src/shared/glass.css, silver theme.
enum Glass {
    static let text = Color(hex: 0x1B1D22)
    static let text2 = Color(hex: 0x4A4F59)
    static let text3 = Color(hex: 0x7B818D)
    static let fill = Color(hex: 0x768094).opacity(0.13)
    static let accent = Color(hex: 0x0A7AFF)
    static let ok = Color(hex: 0x1F9D4C)

    /// Diamond-cut metal: alternating bright and dark facets around the edge (CSS `--metal`).
    static let metal = AngularGradient(
        gradient: Gradient(colors: ([
            0xFBFCFD, 0xA5ADB8, 0xEEF1F4, 0x7B8490, 0xDFE3E8, 0xFFFFFF,
            0x99A1AC, 0xF3F5F7, 0x727A86, 0xE6E9ED, 0xFBFCFD,
        ] as [UInt32]).map { Color(hex: $0) }),
        center: .center,
        angle: .degrees(200)
    )

    /// Light catching the edge of a pane of glass (CSS `--rim`).
    static let rim = LinearGradient(
        colors: [.white.opacity(0.95), .white.opacity(0.35), .white.opacity(0), .white.opacity(0.4)],
        startPoint: .topLeading,
        endPoint: .bottomTrailing
    )

    static func title(_ size: CGFloat) -> Font { .system(size: size, weight: .bold) }
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

/// Soft colour blobs for the glass to blur, like `--wallpaper`.
struct GlassWallpaper: View {
    var body: some View {
        ZStack {
            LinearGradient(colors: [Color(hex: 0xF5F7FB), Color(hex: 0xE2E7EF)], startPoint: .topLeading, endPoint: .bottomTrailing)
            blob(0xBCD5FF, at: UnitPoint(x: 0.08, y: 0.06))
            blob(0xE2D6FF, at: UnitPoint(x: 0.96, y: 0.14))
            blob(0xC3EEE2, at: UnitPoint(x: 0.82, y: 0.96))
            blob(0xFFDBE7, at: UnitPoint(x: 0.14, y: 0.92))
        }
        .ignoresSafeArea()
    }

    private func blob(_ hex: UInt32, at point: UnitPoint) -> some View {
        RadialGradient(colors: [Color(hex: hex), Color(hex: hex).opacity(0)], center: point, startRadius: 0, endRadius: 380)
    }
}

/// Frosted card, like `.card` in glass.css; `metal` gives it the diamond-cut edge of `.tape`.
struct GlassCard: ViewModifier {
    var metal = false

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 24, style: .continuous)
        content
            .padding(18)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(metal ? Material.regularMaterial : Material.ultraThinMaterial, in: shape)
            .overlay(shape.strokeBorder(metal ? AnyShapeStyle(Glass.metal) : AnyShapeStyle(Glass.rim), lineWidth: metal ? 1.5 : 1))
            .shadow(color: .black.opacity(0.08), radius: 14, x: 0, y: 8)
    }
}

/// Capsule glass button; `primary` is tinted with a diamond-cut rim.
struct GlassButton: ButtonStyle {
    var primary = false

    func makeBody(configuration: Configuration) -> some View {
        let shape = Capsule(style: .continuous)
        configuration.label
            .font(.body.weight(.semibold))
            .padding(.horizontal, 18)
            .padding(.vertical, 11)
            .foregroundColor(primary ? .white : Glass.text)
            .background {
                if primary {
                    shape.fill(LinearGradient(colors: [Color(hex: 0x4EA2FF), Glass.accent], startPoint: .top, endPoint: .center))
                } else {
                    shape.fill(Material.regularMaterial)
                }
            }
            .overlay(shape.strokeBorder(primary ? AnyShapeStyle(Glass.metal) : AnyShapeStyle(Glass.rim), lineWidth: primary ? 1.5 : 1))
            .shadow(color: primary ? Glass.accent.opacity(0.3) : .black.opacity(0.06), radius: 10, x: 0, y: 5)
            .scaleEffect(configuration.isPressed ? 0.96 : 1)
            .animation(.spring(response: 0.25, dampingFraction: 0.6), value: configuration.isPressed)
    }
}

extension View {
    func glassCard(metal: Bool = false) -> some View { modifier(GlassCard(metal: metal)) }
}
