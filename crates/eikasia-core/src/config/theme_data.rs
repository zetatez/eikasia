//! Built-in theme palettes.
//!
//! Kept apart from `config.rs` so the configuration logic stays readable; the
//! public path is still `eikasia_core::config::THEME_PRESETS` via a re-export.
//!
//! Contrast rule for every preset: each of the seven text slots (`normal`,
//! `comment`, `string`, `function`, `error`, `diff_add`, `diff_delete`) clears
//! WCAG AA (4.5:1) against both `background` and `panel`, and `normal` clears
//! WCAG AAA (7:1) on both. Added and deleted diff inks stay visually distinct.
//! `panel` stays a visible but quiet step from the page (ratio 1.05–1.45).

/// A built-in `[theme] preset` palette. `None` slots mean "use the color the
/// consumer would use without any theme at all".
pub struct ThemePreset {
    pub name: &'static str,
    pub description: &'static str,
    pub background: Option<&'static str>,
    pub normal: Option<&'static str>,
    pub comment: Option<&'static str>,
    pub string: Option<&'static str>,
    pub function: Option<&'static str>,
    pub error: Option<&'static str>,
    pub diff_add: Option<&'static str>,
    pub diff_delete: Option<&'static str>,
    pub panel: Option<&'static str>,
    /// Faint alternate-row tint painted across the page. `None` leaves the
    /// background flat.
    pub stripe: Option<&'static str>,
}

impl ThemePreset {
    pub fn slot(&self, name: &str) -> Option<&'static str> {
        match name {
            "background" => self.background,
            "normal" => self.normal,
            "comment" => self.comment,
            "string" => self.string,
            "function" => self.function,
            "error" => self.error,
            "diff_add" => self.diff_add,
            "diff_delete" => self.diff_delete,
            "panel" => self.panel,
            "stripe" => self.stripe,
            _ => None,
        }
    }
}

/// Every built-in preset. Names follow `<light|dark>-<scheme>` and resolve
/// through [`theme_preset`]. This array keeps each scheme's light and dark
/// variants adjacent; the `/colorscheme` picker groups all light palettes
/// before dark ones and sorts each group by scheme name.
pub static THEME_PRESETS: &[ThemePreset] = &[
    ThemePreset {
        name: "light-ayu",
        description: "Ayu Light (readability adapted)",
        // ayu-theme/ayu-colors themes/light.yaml; text accents are darkened
        // for the TUI's small text while keeping the green/orange/red roles.
        background: Some("#fcfcfc"),
        normal: Some("#4e5256"),
        comment: Some("#696f78"),
        string: Some("#587600"),
        function: Some("#996000"),
        error: Some("#bf3434"),
        diff_add: Some("#387b28"),
        diff_delete: Some("#bf344b"),
        panel: Some("#f3f4f6"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-ayu",
        description: "Ayu Dark (readability adapted)",
        // ayu-theme/ayu-colors themes/dark.yaml, not the Mirage variant.
        // Comments are lifted so they remain readable on the dark page.
        background: Some("#10141c"),
        normal: Some("#bfbdb6"),
        comment: Some("#858f9b"),
        string: Some("#aad94c"),
        function: Some("#ffb454"),
        error: Some("#f07178"),
        diff_add: Some("#70bf56"),
        diff_delete: Some("#f26d78"),
        panel: Some("#171b25"),
        stripe: None,
    },
    ThemePreset {
        name: "light-delek",
        description: "Vim Delek",
        background: Some("#ffffff"),
        normal: Some("#000000"),
        comment: Some("#bf0000"),
        string: Some("#006d00"),
        function: Some("#006868"),
        error: Some("#bf0000"),
        diff_add: Some("#476547"),
        diff_delete: Some("#884488"),
        panel: Some("#bde0eb"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-desert",
        description: "Vim Desert",
        background: Some("#333333"),
        normal: Some("#ffffff"),
        comment: Some("#6dceeb"),
        string: Some("#ffa2a2"),
        function: Some("#89fb98"),
        error: Some("#ff9f9f"),
        diff_add: Some("#a5c0a5"),
        diff_delete: Some("#d5acd5"),
        panel: Some("#484848"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-dracula",
        description: "Dracula",
        background: Some("#282a36"),
        normal: Some("#f8f8f2"),
        comment: Some("#a4aeca"),
        string: Some("#f1fa8c"),
        function: Some("#50fa7b"),
        error: Some("#ff8f8f"),
        diff_add: Some("#50fa7b"),
        diff_delete: Some("#ff9191"),
        panel: Some("#3e4052"),
        stripe: None,
    },
    ThemePreset {
        name: "light-eikasia",
        description: "eikasia Light",
        // The house light palette: a paper-white page with near-black ink,
        // muted sea-green literals and a clear blue for functions, so long
        // English text and formulas read like print rather than a glowing
        // syntax theme.
        background: Some("#fcfdfd"),
        normal: Some("#333333"),
        comment: Some("#6a6a6a"),
        string: Some("#42733d"),
        function: Some("#0e5bf4"),
        error: Some("#d21922"),
        diff_add: Some("#43753e"),
        diff_delete: Some("#cf1922"),
        panel: Some("#ebeeef"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-eikasia",
        description: "eikasia Dark",
        // The same hue roles as `light-eikasia`, on a deep blue-grey page instead
        // of white: paper-white ink, muted grey comments, and sea-green/blue/
        // coral accents, with the blue lifted so every slot clears 4.5:1 on
        // the page.
        background: Some("#171b1c"),
        normal: Some("#d8dad8"),
        comment: Some("#99a09e"),
        string: Some("#80b979"),
        function: Some("#568cf8"),
        error: Some("#ec5f66"),
        diff_add: Some("#80b979"),
        diff_delete: Some("#ec5f66"),
        panel: Some("#202627"),
        stripe: None,
    },
    ThemePreset {
        name: "light-eink",
        description: "E-ink Paper",
        // High-contrast ink on warm paper with only a trace of color, so the
        // UI stays readable on grayscale panels and in bright ambient light.
        background: Some("#f4f2ec"),
        normal: Some("#23231f"),
        comment: Some("#68655d"),
        string: Some("#46574a"),
        function: Some("#2c4657"),
        error: Some("#8a3a30"),
        diff_add: Some("#46574a"),
        diff_delete: Some("#8a3a30"),
        panel: Some("#e9e6dc"),
        stripe: None,
    },
    ThemePreset {
        name: "light-everforest",
        description: "Everforest Light Medium (readability adapted)",
        // sainnhe/everforest autoload/everforest.vim, medium backgrounds.
        // Muted light accents are darkened without changing their hue roles.
        background: Some("#fdf6e3"),
        normal: Some("#475158"),
        comment: Some("#606e5e"),
        string: Some("#5c6b00"),
        function: Some("#256b91"),
        error: Some("#bc3937"),
        diff_add: Some("#5c6b00"),
        diff_delete: Some("#bc3937"),
        panel: Some("#f4f0d9"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-everforest",
        description: "Everforest Dark Medium",
        background: Some("#2d353b"),
        normal: Some("#dbd1ba"),
        comment: Some("#a1ada4"),
        string: Some("#a7c080"),
        function: Some("#7fbbb3"),
        error: Some("#ea9192"),
        diff_add: Some("#a7c080"),
        diff_delete: Some("#ea9294"),
        panel: Some("#343f44"),
        stripe: None,
    },
    ThemePreset {
        name: "light-flexoki",
        description: "Flexoki Light",
        // stephango.com/flexoki: paper page #fffcf0, base-50 panel #f2f0e5,
        // ink-black body text #100f0f. The upstream inks are tuned for a
        // lighter surface: green #879a39, orange #da702c and red #d14d41 fall
        // under 4.5:1 on paper, so each is darkened along its hue (green ->
        // #5c6f1e, orange -> #a9541e, red -> #b0362c) to clear the page and
        // its panel. Diff add uses a deeper green (#566320) so it reads apart
        // from string.
        background: Some("#fffcf0"),
        normal: Some("#100f0f"),
        comment: Some("#6d6c67"),
        string: Some("#5c6f1e"),
        function: Some("#a9541e"),
        error: Some("#b0362c"),
        diff_add: Some("#566320"),
        diff_delete: Some("#b0362c"),
        panel: Some("#f2f0e5"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-flexoki",
        description: "Flexoki Dark",
        // stephango.com/flexoki: ink-black page #100f0f, base-950 panel
        // #1c1b1a, cream body text #cecdc3, with green/yellow/red inks.
        // Comments are lifted from tx-3 #6f6e69 (3.9:1, too faint) to #8f8e88
        // and red from #d14d41 to #e06c60, both to clear 4.5:1 on the page and
        // its panel. Diff add uses a lighter green (#a3b85a) so it reads apart
        // from string.
        background: Some("#100f0f"),
        normal: Some("#cecdc3"),
        comment: Some("#8f8e88"),
        string: Some("#879a39"),
        function: Some("#d0a215"),
        error: Some("#e06c60"),
        diff_add: Some("#a3b85a"),
        diff_delete: Some("#e06c60"),
        panel: Some("#1c1b1a"),
        stripe: None,
    },
    ThemePreset {
        name: "light-github",
        description: "GitHub Light / Primer",
        background: Some("#ffffff"),
        normal: Some("#1f2328"),
        comment: Some("#656d76"),
        string: Some("#032f62"),
        function: Some("#8250df"),
        error: Some("#cf222e"),
        diff_add: Some("#1a7f37"),
        diff_delete: Some("#cf222e"),
        panel: Some("#f6f8fa"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-github",
        description: "GitHub Dark / Primer",
        background: Some("#0d1117"),
        normal: Some("#e6edf3"),
        comment: Some("#8b949e"),
        string: Some("#a5d6ff"),
        function: Some("#d2a8ff"),
        error: Some("#ff7b72"),
        diff_add: Some("#3fb950"),
        diff_delete: Some("#f85149"),
        panel: Some("#161b22"),
        stripe: None,
    },
    ThemePreset {
        name: "light-gruvbox",
        description: "Gruvbox Light (readability adapted)",
        // morhetz/gruvbox colors/gruvbox.vim: bg0 #fbf1c7, fg1 #3c3836,
        // gray #928374, green #79740e, blue #076678, red #9d0006.
        // Comments and green sit just under 4.5:1 on the cream page, so both
        // are darkened by one step; blue and red already pass.
        background: Some("#fbf1c7"),
        normal: Some("#3c3836"),
        comment: Some("#695e53"),
        string: Some("#635f0c"),
        function: Some("#076678"),
        error: Some("#9d0006"),
        diff_add: Some("#66610c"),
        diff_delete: Some("#9d0006"),
        panel: Some("#ebdbb2"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-gruvbox",
        description: "Gruvbox Dark",
        background: Some("#282828"),
        normal: Some("#ebdbb2"),
        comment: Some("#ada297"),
        string: Some("#b8bb26"),
        function: Some("#fabd2f"),
        error: Some("#fc7e6e"),
        diff_add: Some("#acab1d"),
        diff_delete: Some("#ee8783"),
        panel: Some("#3c3836"),
        stripe: None,
    },
    ThemePreset {
        name: "light-modus",
        description: "Modus Operandi",
        // protesilaos/modus-themes modus-themes.el, standard palettes.
        background: Some("#ffffff"),
        normal: Some("#000000"),
        comment: Some("#595959"),
        string: Some("#006800"),
        function: Some("#0031a9"),
        error: Some("#a60000"),
        diff_add: Some("#316500"),
        diff_delete: Some("#a60000"),
        panel: Some("#f2f2f2"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-modus",
        description: "Modus Vivendi",
        background: Some("#000000"),
        normal: Some("#ffffff"),
        comment: Some("#989898"),
        string: Some("#44bc44"),
        function: Some("#2fafff"),
        error: Some("#ff5f59"),
        diff_add: Some("#70b900"),
        diff_delete: Some("#ff5f59"),
        panel: Some("#1e1e1e"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-monokai",
        description: "Sublime Text Monokai",
        background: Some("#272822"),
        normal: Some("#f8f8f2"),
        comment: Some("#aca998"),
        string: Some("#e6db74"),
        function: Some("#66d9ef"),
        error: Some("#fb82ae"),
        diff_add: Some("#a6e22e"),
        diff_delete: Some("#fb84af"),
        panel: Some("#3e3d32"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-nord",
        description: "Nord (readability adapted)",
        // nordtheme.com: nord0 #2e3440 page, nord1 #3b4252 panel, nord5
        // #e5e9f0 body text, nord8 #88c0d0 (frost) for functions and nord14
        // #a3be8c (aurora green) for strings. Nord's official comment (nord3
        // #4c566a, ~1.9:1) and error (nord11 #bf616a, ~3.0:1) are lifted to
        // readable variants along their hue, and diff add uses a brighter
        // aurora green (#b8d49e) so it reads apart from string.
        background: Some("#2e3440"),
        normal: Some("#e5e9f0"),
        comment: Some("#a7b0c0"),
        string: Some("#a3be8c"),
        function: Some("#88c0d0"),
        error: Some("#e09fa5"),
        diff_add: Some("#b8d49e"),
        diff_delete: Some("#e09fa5"),
        panel: Some("#3b4252"),
        stripe: None,
    },
    ThemePreset {
        name: "light-ocean",
        description: "Ocean (sunlit swell, sea foam)",
        // Sun on open water: the page is sea foam, the body text is the deep
        // water below it, and strings and functions are the two blues a wave
        // shows as it turns over. Errors keep a coral edge. Flat by design:
        // the swell belongs in the colors, not in ruled rows.
        background: Some("#eef8fb"),
        normal: Some("#16414f"),
        comment: Some("#3f6b79"),
        string: Some("#0b6b84"),
        function: Some("#1b5a8c"),
        error: Some("#a8483a"),
        diff_add: Some("#11705a"),
        diff_delete: Some("#a8483a"),
        panel: Some("#ffffff"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-ocean",
        description: "Ocean (night swell, luminous foam)",
        // The same water after dark: the page drops to the deep, the body
        // text becomes breaking foam, and strings and functions carry the lit
        // face of the wave. Foam stays just short of pure white so it glows
        // without burning into the terminal. Flat like its sibling.
        background: Some("#04161d"),
        normal: Some("#cfeff5"),
        comment: Some("#8cb4bd"),
        string: Some("#7ee6f0"),
        function: Some("#5ac8f5"),
        error: Some("#ff9e8a"),
        diff_add: Some("#7ff0c8"),
        diff_delete: Some("#ff9e8a"),
        panel: Some("#0b2831"),
        stripe: None,
    },
    ThemePreset {
        name: "light-oled",
        description: "OLED White",
        // The bright mirror of `dark-oled`: a pure-white page with a quiet
        // #f0f0f0 panel and high-contrast inks. Green is darkened from
        // #1a7f37 (4.46:1 on the panel) to #146c2e so string and diff add
        // clear 4.5:1 on both surfaces; body text clears 7:1.
        background: Some("#ffffff"),
        normal: Some("#1a1a1a"),
        comment: Some("#5a5a5a"),
        string: Some("#146c2e"),
        function: Some("#0b57d0"),
        error: Some("#c0252b"),
        diff_add: Some("#146c2e"),
        diff_delete: Some("#c0252b"),
        panel: Some("#f0f0f0"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-oled",
        description: "OLED Black",
        // Pure-black page for OLED panels: black pixels are unlit, so the
        // page drops to #000000 and the panel stays a quiet step above it.
        // Every ink is a light, readable variant that clears 4.5:1 on both
        // surfaces (body text clears 7:1).
        background: Some("#000000"),
        normal: Some("#d0d0d0"),
        comment: Some("#8a8a8a"),
        string: Some("#7fd39a"),
        function: Some("#6cb6ff"),
        error: Some("#f27474"),
        diff_add: Some("#7fd39a"),
        diff_delete: Some("#f27474"),
        panel: Some("#141414"),
        stripe: None,
    },
    ThemePreset {
        name: "light-papercolor",
        description: "PaperColor Light (readability adapted)",
        // NLKNguyen/papercolor-theme colors/PaperColor.vim, default light.
        // Darken grey comments and green text for the light paper background.
        background: Some("#eeeeee"),
        normal: Some("#444444"),
        comment: Some("#646464"),
        string: Some("#4c6d00"),
        function: Some("#005f87"),
        error: Some("#af0000"),
        diff_add: Some("#007000"),
        diff_delete: Some("#af0000"),
        panel: Some("#e4e4e4"),
        stripe: None,
    },
    ThemePreset {
        name: "light-peachpuff",
        description: "Vim PeachPuff (readability adapted)",
        // Vim's $VIMRUNTIME/colors/peachpuff.vim with X11 names: Normal is
        // Black on PeachPuff #ffdab9, Comment #406090, Constant #c00058,
        // Identifier #2e8b57, Statement #a52a2a.
        // SeaGreen is only 3.2:1 on the peach page, so it is darkened to clear
        // 4.5:1 on both the page and its panel; the other accents already pass.
        background: Some("#ffdab9"),
        normal: Some("#000000"),
        comment: Some("#406090"),
        string: Some("#c00058"),
        function: Some("#226e49"),
        error: Some("#a52a2a"),
        diff_add: Some("#226d48"),
        diff_delete: Some("#a52a2a"),
        panel: Some("#ffe4c4"),
        // The peach page stays flat: no alternate-row rule.
        stripe: None,
    },
    ThemePreset {
        name: "dark-ron",
        description: "Vim Ron",
        background: Some("#000000"),
        normal: Some("#00ffff"),
        comment: Some("#00ff00"),
        string: Some("#00ffff"),
        function: Some("#ffff00"),
        error: Some("#ff4c4c"),
        diff_add: Some("#6f9a6f"),
        diff_delete: Some("#bb77bb"),
        panel: Some("#262626"),
        stripe: None,
    },
    ThemePreset {
        name: "light-rose-pine",
        description: "Rosé Pine Dawn",
        background: Some("#faf4ed"),
        normal: Some("#464261"),
        comment: Some("#6b657a"),
        string: Some("#925b0f"),
        function: Some("#286983"),
        error: Some("#a04d65"),
        diff_add: Some("#406e76"),
        diff_delete: Some("#a14d65"),
        panel: Some("#f2e9e1"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-rose-pine",
        description: "Rosé Pine (Main dark)",
        // rosepinetheme.com Main: base #191724 page, surface #1f1d2e panel,
        // text #e0def4, subtle #908caa, foam #9ccfd8, iris #c4a7e7 and love
        // #eb6f92. All official inks clear 4.5:1 on both surfaces; the diff
        // pair uses a mint green for additions (distinct from foam) and love
        // for deletions.
        background: Some("#191724"),
        normal: Some("#e0def4"),
        comment: Some("#908caa"),
        string: Some("#9ccfd8"),
        function: Some("#c4a7e7"),
        error: Some("#eb6f92"),
        diff_add: Some("#a3d9a5"),
        diff_delete: Some("#eb6f92"),
        panel: Some("#1f1d2e"),
        stripe: None,
    },
    ThemePreset {
        name: "light-sixteen",
        description: "Sublime Text Sixteen",
        // Sublime's Sixteen: a white canvas with grey ink and Chris Kempson's
        // base16 accents. Values come from the shipped
        // Sixteen.sublime-color-scheme variables.
        background: Some("#ffffff"),
        normal: Some("#4e4e4e"),
        comment: Some("#6a6a6a"),
        string: Some("#5c7026"),
        function: Some("#1e6ca9"),
        error: Some("#c62f2a"),
        diff_add: Some("#5d7126"),
        diff_delete: Some("#c62f2b"),
        panel: Some("#ededed"),
        stripe: None,
    },
    ThemePreset {
        name: "light-solarized",
        description: "Solarized Light (readability adapted)",
        // ethanschoonover/solarized: base3 #fdf6e3 page, base01 #586e75 ink,
        // base1 #93a1a1 comments, green #859900, blue #268bd2, red #dc322f,
        // base2 #eee8d5 panels. Solarized's own ratios are tuned for base00
        // text; on base3 the comment and accent hues fall short, so each is
        // darkened just enough to clear 4.5:1 on the page and its panel while
        // keeping its hue.
        background: Some("#fdf6e3"),
        normal: Some("#3e4e53"),
        comment: Some("#606969"),
        string: Some("#5d6b00"),
        function: Some("#1d699f"),
        error: Some("#c32c29"),
        diff_add: Some("#5f6d00"),
        diff_delete: Some("#c02b29"),
        panel: Some("#eee8d5"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-solarized",
        description: "Solarized Dark",
        background: Some("#002b36"),
        normal: Some("#b8c2c4"),
        comment: Some("#879ea4"),
        string: Some("#2dada3"),
        function: Some("#4da3de"),
        error: Some("#e87b78"),
        diff_add: Some("#91a600"),
        diff_delete: Some("#e87b78"),
        panel: Some("#073642"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-vesper",
        description: "Vesper (readability adapted)",
        // raunofreiberg/vesper themes/Vesper-dark-color-theme.json.
        // Use opaque, readable comments instead of the upstream alpha color.
        background: Some("#101010"),
        normal: Some("#ffffff"),
        comment: Some("#8b8b8b"),
        string: Some("#99ffe4"),
        function: Some("#ffc799"),
        error: Some("#ff8080"),
        diff_add: Some("#99ffe4"),
        diff_delete: Some("#ff8080"),
        panel: Some("#1c1c1c"),
        stripe: None,
    },
    ThemePreset {
        name: "dark-zenwritten",
        description: "Zenwritten Dark (readability adapted)",
        // mcchrish/zenbones.nvim extras/kitty/zenwritten_dark.conf.
        // Keep syntax monochrome; reserve the terminal palette's hues for
        // errors and diff text, with a quiet grey panel and readable comments.
        background: Some("#191919"),
        normal: Some("#bebebe"),
        comment: Some("#999999"),
        string: Some("#bbbbbb"),
        function: Some("#c9c9c9"),
        error: Some("#e17a87"),
        diff_add: Some("#89a172"),
        diff_delete: Some("#e17d89"),
        panel: Some("#303030"),
        stripe: None,
    },
];

#[cfg(test)]
mod tests {
    use super::THEME_PRESETS;

    fn rgb(value: &str) -> (u8, u8, u8) {
        let hex = value
            .strip_prefix('#')
            .unwrap_or_else(|| panic!("expected #rrggbb, got {value}"));
        assert_eq!(hex.len(), 6, "expected #rrggbb, got {value}");
        (
            u8::from_str_radix(&hex[0..2], 16).expect("red channel"),
            u8::from_str_radix(&hex[2..4], 16).expect("green channel"),
            u8::from_str_radix(&hex[4..6], 16).expect("blue channel"),
        )
    }

    fn luminance(value: &str) -> f64 {
        let (red, green, blue) = rgb(value);
        let linear = |channel: u8| {
            let channel = f64::from(channel) / 255.0;
            if channel <= 0.04045 {
                channel / 12.92
            } else {
                ((channel + 0.055) / 1.055).powf(2.4)
            }
        };
        0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }

    fn contrast(a: &str, b: &str) -> f64 {
        let (first, second) = (luminance(a), luminance(b));
        (first.max(second) + 0.05) / (first.min(second) + 0.05)
    }

    /// Every preset must stay readable on both its page and its panel.
    ///
    /// `normal` clears WCAG AAA (7:1) and the other six text slots clear AA
    /// (4.5:1), including diff inks; the panel stays a visible but quiet step
    /// from the page; and the diff pair, error vs function/string stay distinct.
    #[test]
    fn presets_clear_contrast_on_background_and_panel() {
        const TEXT_SLOTS: [&str; 7] = [
            "normal",
            "comment",
            "string",
            "function",
            "error",
            "diff_add",
            "diff_delete",
        ];
        for preset in THEME_PRESETS {
            let name = preset.name;
            let background = preset.background.expect("background");
            let panel = preset.panel.expect("panel");
            assert_ne!(background, panel, "{name}: panel equals background");
            let panel_ratio = contrast(background, panel);
            assert!(
                (1.05..=1.45).contains(&panel_ratio),
                "{name}: panel/background is {panel_ratio:.2}:1"
            );
            for slot in TEXT_SLOTS {
                let value = preset
                    .slot(slot)
                    .unwrap_or_else(|| panic!("{name} is missing {slot}"));
                let threshold = if slot == "normal" { 7.0 } else { 4.5 };
                for (surface_name, surface) in [("background", background), ("panel", panel)] {
                    let ratio = contrast(value, surface);
                    assert!(
                        ratio >= threshold,
                        "{name} {slot} on {surface_name} is {ratio:.2}:1 (need {threshold}:1)"
                    );
                }
            }
            assert_ne!(
                preset.diff_add, preset.diff_delete,
                "{name}: diff_add and diff_delete share a colour"
            );
            assert_ne!(
                preset.error, preset.function,
                "{name}: error and function share a colour"
            );
            assert_ne!(
                preset.error, preset.string,
                "{name}: error and string share a colour"
            );
            assert_ne!(
                preset.comment, preset.normal,
                "{name}: comment and normal share a colour"
            );
        }
    }

    /// The shipped palette additions resolve, name cleanly, and keep their
    /// light/dark pairs together. The contrast test above covers them too.
    #[test]
    fn rose_pine_nord_and_flexoki_presets_resolve_and_pair() {
        use super::super::theme_preset;
        use std::collections::BTreeSet;

        let added = [
            "dark-rose-pine",
            "dark-nord",
            "dark-flexoki",
            "light-flexoki",
        ];
        let mut names = BTreeSet::new();
        for preset in THEME_PRESETS {
            assert!(
                names.insert(preset.name),
                "duplicate preset {}",
                preset.name
            );
        }
        for name in added {
            let preset = theme_preset(name).unwrap_or_else(|| panic!("{name} is missing"));
            assert_eq!(preset.name, name);
            assert!(
                !preset.description.trim().is_empty(),
                "{name} needs a description"
            );
            let (brightness, scheme) = name.split_once('-').expect("brightness prefix");
            assert!(
                brightness == "light" || brightness == "dark",
                "{name} prefix"
            );
            assert!(!scheme.starts_with("light-") && !scheme.starts_with("dark-"));
            for slot in [
                "background",
                "normal",
                "comment",
                "string",
                "function",
                "error",
                "diff_add",
                "diff_delete",
                "panel",
            ] {
                assert!(preset.slot(slot).is_some(), "{name} is missing {slot}");
            }
        }
        // Pairs: Rosé Pine Dawn + Main and both Flexoki polarities.
        assert!(theme_preset("light-rose-pine").is_some());
        assert!(theme_preset("dark-rose-pine").is_some());
        assert!(theme_preset("light-flexoki").is_some());
        assert!(theme_preset("dark-flexoki").is_some());
        assert_eq!(THEME_PRESETS.len(), 34);
        // The array's first entry stays `light-ayu` so the picker preview and
        // `THEME_PRESETS[0]` callers keep a stable anchor.
        assert_eq!(THEME_PRESETS[0].name, "light-ayu");
    }

    /// The OLED preset is pure black with a quiet raised panel, resolves by
    /// name, and fills every slot the theme consumer reads.
    #[test]
    fn oled_preset_is_pure_black_and_resolves() {
        use super::super::theme_preset;

        let preset = theme_preset("dark-oled").expect("dark-oled must resolve");
        assert_eq!(preset.name, "dark-oled");
        assert!(!preset.description.trim().is_empty());
        assert_eq!(preset.background, Some("#000000"));
        assert_eq!(preset.panel, Some("#141414"));
        assert_ne!(preset.background, preset.panel);
        let ratio = contrast(preset.background.expect("bg"), preset.panel.expect("panel"));
        assert!(
            (1.05..=1.45).contains(&ratio),
            "dark-oled panel/background is {ratio:.2}:1"
        );
        for slot in [
            "background",
            "normal",
            "comment",
            "string",
            "function",
            "error",
            "diff_add",
            "diff_delete",
            "panel",
        ] {
            assert!(preset.slot(slot).is_some(), "dark-oled is missing {slot}");
        }
        let mut names = std::collections::BTreeSet::new();
        for entry in THEME_PRESETS {
            assert!(names.insert(entry.name), "duplicate preset {}", entry.name);
        }
        assert_eq!(THEME_PRESETS.len(), 34);
    }

    /// The white OLED mirror resolves, sits on a pure-white page with a quiet
    /// raised panel, and fills every slot the theme consumer reads.
    #[test]
    fn light_oled_preset_is_pure_white_and_resolves() {
        use super::super::theme_preset;

        let preset = theme_preset("light-oled").expect("light-oled must resolve");
        assert_eq!(preset.name, "light-oled");
        assert!(!preset.description.trim().is_empty());
        assert_eq!(preset.background, Some("#ffffff"));
        assert_eq!(preset.panel, Some("#f0f0f0"));
        assert_ne!(preset.background, preset.panel);
        let ratio = contrast(preset.background.expect("bg"), preset.panel.expect("panel"));
        assert!(
            (1.05..=1.45).contains(&ratio),
            "light-oled panel/background is {ratio:.2}:1"
        );
        for slot in [
            "background",
            "normal",
            "comment",
            "string",
            "function",
            "error",
            "diff_add",
            "diff_delete",
            "panel",
        ] {
            assert!(preset.slot(slot).is_some(), "light-oled is missing {slot}");
        }
        let (brightness, scheme) = preset.name.split_once('-').expect("brightness prefix");
        assert_eq!(brightness, "light");
        assert_eq!(scheme, "oled");
        let mut names = std::collections::BTreeSet::new();
        for entry in THEME_PRESETS {
            assert!(names.insert(entry.name), "duplicate preset {}", entry.name);
        }
        assert_eq!(THEME_PRESETS.len(), 34);
        assert_eq!(THEME_PRESETS[0].name, "light-ayu");
    }
}
