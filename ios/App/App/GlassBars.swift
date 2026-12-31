import UIKit
import WebKit
import Capacitor

// The tab bar and mini player, drawn natively on iOS 26+ so they get real Liquid
// Glass (it bends what is behind it, which a web view cannot do). The web app
// stays in charge of where they sit, what they show and when they hide; taps are
// reported back to it. See src/native/glassBars.ts.

class QRougeeBridgeViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(GlassBarsPlugin())
        if #available(iOS 26.0, *) {
            // Set before any page script runs, so the first render already knows.
            let flag = WKUserScript(
                source: "window.__qrougeeGlassBars = true;",
                injectionTime: .atDocumentStart,
                forMainFrameOnly: true
            )
            webView?.configuration.userContentController.addUserScript(flag)
        }
    }
}

@objc(GlassBarsPlugin)
public class GlassBarsPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "GlassBarsPlugin"
    public let jsName = "GlassBars"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "update", returnType: CAPPluginReturnPromise)
    ]

    // Held as plain UIViews because the glass types only exist on iOS 26+.
    private var tabsView: UIView?
    private var playerView: UIView?

    @objc func update(_ call: CAPPluginCall) {
        let dark = call.getBool("dark", true)
        let tabs = call.getObject("tabs") ?? [:]
        let player = call.getObject("player") ?? [:]

        DispatchQueue.main.async { [weak self] in
            guard #available(iOS 26.0, *), let self = self, let host = self.bridge?.webView else {
                call.resolve(["available": false])
                return
            }
            // The player goes underneath, so the tabs slide in over it.
            let mini = self.playerBar(in: host)
            let bar = self.tabBar(in: host)
            mini.setDark(dark)
            bar.setDark(dark)
            mini.show(
                title: player["title"] as? String ?? "",
                artist: player["artist"] as? String ?? "",
                cover: player["cover"] as? String ?? "",
                playing: player["playing"] as? Bool ?? false
            )
            mini.move(to: Self.rect(player), visible: player["visible"] as? Bool ?? false,
                      animated: player["animated"] as? Bool ?? false)
            bar.move(to: Self.rect(tabs), visible: tabs["visible"] as? Bool ?? false,
                     animated: tabs["animated"] as? Bool ?? false)
            bar.setActive(GlassTabBar.Tab(rawValue: tabs["active"] as? String ?? ""))
            call.resolve(["available": true])
        }
    }

    private static func rect(_ place: JSObject) -> CGRect {
        func number(_ key: String) -> CGFloat {
            if let value = place[key] as? Double { return CGFloat(value) }
            if let value = place[key] as? Int { return CGFloat(value) }
            if let value = place[key] as? NSNumber { return CGFloat(value.doubleValue) }
            return 0
        }
        return CGRect(x: number("x"), y: number("y"), width: number("width"), height: number("height"))
    }

    @available(iOS 26.0, *)
    private func tabBar(in host: UIView) -> GlassTabBar {
        if let existing = tabsView as? GlassTabBar { return existing }
        let bar = GlassTabBar(frame: .zero)
        bar.onTap = { [weak self] tab in
            self?.notifyListeners("tab", data: ["tab": tab.rawValue])
        }
        host.addSubview(bar)
        tabsView = bar
        return bar
    }

    @available(iOS 26.0, *)
    private func playerBar(in host: UIView) -> GlassPlayerBar {
        if let existing = playerView as? GlassPlayerBar { return existing }
        let bar = GlassPlayerBar(frame: .zero)
        bar.onEvent = { [weak self] event in
            self?.notifyListeners(event, data: [:])
        }
        host.addSubview(bar)
        playerView = bar
        return bar
    }
}

/// A floating capsule of clear glass that slides in and out from below.
@available(iOS 26.0, *)
class GlassBar: UIView {
    let glass = UIVisualEffectView()
    private(set) var isDark = true
    private var shown = false
    private var styled = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        glass.cornerConfiguration = .capsule()
        glass.contentView.isUserInteractionEnabled = true
        addSubview(glass)
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    var ink: UIColor { isDark ? .white : .black }

    func setDark(_ dark: Bool) {
        guard !styled || dark != isDark else { return }
        styled = true
        isDark = dark
        overrideUserInterfaceStyle = dark ? .dark : .light
        let effect = UIGlassEffect(style: .clear)
        effect.isInteractive = true
        // A little smoke (or milk) so the icons stay readable over any cover.
        effect.tintColor = dark ? UIColor(white: 0.08, alpha: 0.22) : UIColor(white: 1, alpha: 0.35)
        glass.effect = effect
        restyle()
    }

    /// Colours that depend on light / dark.
    func restyle() {}

    func move(to frame: CGRect, visible: Bool, animated: Bool) {
        let show = visible && frame.width > 0 && frame.height > 0
        if frame.width > 0, frame.height > 0 {
            let target = CGPoint(x: frame.midX, y: frame.midY)
            let place = {
                // bounds + center, because the bar may be mid-slide (transformed).
                self.bounds = CGRect(origin: .zero, size: frame.size)
                self.center = target
                self.layoutIfNeeded()
            }
            if animated, shown, show, center != target {
                UIView.animate(
                    withDuration: 0.42, delay: 0, usingSpringWithDamping: 0.86, initialSpringVelocity: 0.3,
                    options: [.beginFromCurrentState, .allowUserInteraction], animations: place, completion: nil
                )
            } else if center != target || bounds.size != frame.size {
                place()
            }
        }
        setShown(show, animated: animated)
    }

    private func setShown(_ show: Bool, animated: Bool) {
        guard show != shown else { return }
        shown = show
        isUserInteractionEnabled = show
        // Slide rather than fade: glass does not render correctly when faded.
        let drop = (superview?.bounds.height ?? 1000) - (center.y - bounds.height / 2) + 24
        let away = CGAffineTransform(translationX: 0, y: max(drop, bounds.height * 2))
        guard animated else {
            layer.removeAllAnimations()
            transform = show ? .identity : away
            isHidden = !show
            return
        }
        if show {
            if isHidden {
                transform = away
                isHidden = false
            }
            UIView.animate(
                withDuration: 0.42, delay: 0, usingSpringWithDamping: 0.82, initialSpringVelocity: 0.4,
                options: [.beginFromCurrentState, .allowUserInteraction],
                animations: { self.transform = .identity }, completion: nil
            )
        } else {
            UIView.animate(
                withDuration: 0.28, delay: 0, options: [.beginFromCurrentState, .curveEaseIn],
                animations: { self.transform = away },
                completion: { _ in
                    if !self.shown { self.isHidden = true }
                }
            )
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        glass.frame = bounds
    }

    func symbol(_ name: String, _ size: CGFloat, _ weight: UIImage.SymbolWeight = .medium) -> UIImage? {
        UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: size, weight: weight))
    }

    /// Keeps icons and text readable over busy covers in the dark theme.
    func shade(_ view: UIView) {
        view.layer.shadowColor = UIColor.black.cgColor
        view.layer.shadowOpacity = isDark ? 0.45 : 0
        view.layer.shadowRadius = 1.5
        view.layer.shadowOffset = CGSize(width: 0, height: 1)
    }
}

@available(iOS 26.0, *)
final class GlassTabBar: GlassBar {
    enum Tab: String, CaseIterable {
        case home, search, upload, library, wallet

        var symbolName: String {
            switch self {
            case .home: return "house"
            case .search: return "magnifyingglass"
            case .upload: return "square.and.arrow.up"
            case .library: return "books.vertical"
            case .wallet: return "wallet.bifold"
            }
        }
    }

    var onTap: ((Tab) -> Void)?

    private let thumb = UIView()
    private let stack = UIStackView()
    private var buttons: [Tab: UIButton] = [:]
    private var active: Tab?

    override init(frame: CGRect) {
        super.init(frame: frame)
        thumb.isUserInteractionEnabled = false
        thumb.alpha = 0
        thumb.layer.cornerCurve = .continuous
        glass.contentView.addSubview(thumb)

        stack.axis = .horizontal
        stack.distribution = .fillEqually
        stack.alignment = .fill
        glass.contentView.addSubview(stack)

        for tab in Tab.allCases {
            let button = UIButton(type: .system)
            button.accessibilityLabel = tab.rawValue.capitalized
            button.addAction(UIAction { [weak self] _ in
                UIImpactFeedbackGenerator(style: .light).impactOccurred()
                self?.onTap?(tab)
            }, for: .touchUpInside)
            buttons[tab] = button
            stack.addArrangedSubview(button)
        }
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func setActive(_ tab: Tab?) {
        guard tab != active else { return }
        active = tab
        restyle()
        layoutIfNeeded()
        placeThumb(animated: true)
    }

    override func restyle() {
        thumb.backgroundColor = isDark ? UIColor(white: 1, alpha: 0.2) : UIColor(white: 1, alpha: 0.6)
        for (tab, button) in buttons {
            let on = tab == active
            let color = on && !isDark ? UIColor(red: 1, green: 0.176, blue: 0.333, alpha: 1) : ink
            var config = UIButton.Configuration.plain()
            config.image = symbol(tab.symbolName, 18, on ? .semibold : .regular)
            config.imagePlacement = .top
            config.imagePadding = 3
            config.contentInsets = .zero
            config.baseForegroundColor = color
            var title = AttributedString(tab.rawValue.capitalized)
            title.font = .systemFont(ofSize: 10, weight: .semibold)
            config.attributedTitle = title
            button.configuration = config
            button.accessibilityTraits = on ? [.button, .selected] : .button
            shade(button)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        stack.frame = bounds.insetBy(dx: 6, dy: 0)
        stack.layoutIfNeeded()
        placeThumb(animated: false)
    }

    private func placeThumb(animated: Bool) {
        guard let tab = active, let button = buttons[tab], bounds.height > 0 else {
            thumb.alpha = 0
            return
        }
        let slot = button.convert(button.bounds, to: glass.contentView)
        let height = bounds.height - 12
        let target = CGRect(x: slot.minX, y: 6, width: slot.width, height: height)
        thumb.layer.cornerRadius = height / 2
        guard thumb.frame != target || thumb.alpha == 0 else { return }
        if animated && thumb.alpha > 0 {
            UIView.animate(
                withDuration: 0.38, delay: 0, usingSpringWithDamping: 0.78, initialSpringVelocity: 0.5,
                options: [.beginFromCurrentState, .allowUserInteraction],
                animations: { self.thumb.frame = target }, completion: nil
            )
        } else {
            thumb.frame = target
        }
        thumb.alpha = 1
    }
}

/// Cover, song and artist, play / pause and next. Tapping it opens the full player.
@available(iOS 26.0, *)
final class GlassPlayerBar: GlassBar {
    var onEvent: ((String) -> Void)?

    private let coverView = UIImageView()
    private let titleLabel = UILabel()
    private let artistLabel = UILabel()
    private let playButton = UIButton(type: .system)
    private let nextButton = UIButton(type: .system)
    private var coverURL = ""
    private var coverTask: URLSessionDataTask?
    private var playing = false

    override init(frame: CGRect) {
        super.init(frame: frame)
        coverView.contentMode = .scaleAspectFill
        coverView.clipsToBounds = true
        coverView.backgroundColor = UIColor(white: 0.5, alpha: 0.35)
        titleLabel.font = .systemFont(ofSize: 14, weight: .semibold)
        artistLabel.font = .systemFont(ofSize: 12, weight: .regular)
        nextButton.accessibilityLabel = "Next song"
        for view in [coverView, titleLabel, artistLabel, playButton, nextButton] {
            glass.contentView.addSubview(view)
        }
        playButton.addAction(UIAction { [weak self] _ in self?.send("playerToggle") }, for: .touchUpInside)
        nextButton.addAction(UIAction { [weak self] _ in self?.send("playerNext") }, for: .touchUpInside)
        glass.contentView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(open)))
        titleLabel.isAccessibilityElement = true
        titleLabel.accessibilityTraits = .button
        titleLabel.accessibilityHint = "Opens the player"
    }

    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func show(title: String, artist: String, cover: String, playing: Bool) {
        titleLabel.text = title
        artistLabel.text = artist
        self.playing = playing
        playButton.accessibilityLabel = playing ? "Pause" : "Play"
        playButton.setImage(symbol(playing ? "pause.fill" : "play.fill", 20), for: .normal)
        loadCover(cover)
    }

    override func restyle() {
        titleLabel.textColor = ink
        artistLabel.textColor = ink.withAlphaComponent(0.7)
        playButton.tintColor = ink
        nextButton.tintColor = ink
        nextButton.setImage(symbol("forward.fill", 17), for: .normal)
        for view in [titleLabel, artistLabel, playButton, nextButton] as [UIView] { shade(view) }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        let height = bounds.height
        let side = max(0, height - 14)
        coverView.frame = CGRect(x: 7, y: 7, width: side, height: side)
        coverView.layer.cornerRadius = side / 2
        nextButton.frame = CGRect(x: bounds.width - 54, y: 0, width: 46, height: height)
        playButton.frame = CGRect(x: bounds.width - 100, y: 0, width: 46, height: height)
        let left = coverView.frame.maxX + 11
        let width = max(0, playButton.frame.minX - left - 4)
        titleLabel.frame = CGRect(x: left, y: height / 2 - 18, width: width, height: 18)
        artistLabel.frame = CGRect(x: left, y: height / 2 + 1, width: width, height: 16)
    }

    private func send(_ event: String) {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
        onEvent?(event)
    }

    @objc private func open() {
        onEvent?("playerOpen")
    }

    private func loadCover(_ urlString: String) {
        guard urlString != coverURL else { return }
        coverURL = urlString
        coverTask?.cancel()
        coverTask = nil
        coverView.image = nil
        guard let url = URL(string: urlString), url.scheme == "https" else { return }
        let task = URLSession.shared.dataTask(with: url) { [weak self] data, _, _ in
            // Covers can be huge; keep only what this little circle needs.
            guard let data = data, let full = UIImage(data: data) else { return }
            let scale = 160 / max(1, min(full.size.width, full.size.height))
            let size = CGSize(width: full.size.width * scale, height: full.size.height * scale)
            let small = scale < 1 ? full.preparingThumbnail(of: size) ?? full : full
            DispatchQueue.main.async {
                guard let self = self, self.coverURL == urlString else { return }
                self.coverView.image = small
            }
        }
        coverTask = task
        task.resume()
    }
}
