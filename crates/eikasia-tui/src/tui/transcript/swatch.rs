//! Inline colour tokens (`#hex`, `rgb()`, `hsl()`, CSS colour names) parsed
//! out of transcript prose so the Markdown renderer can paint them as colour
//! swatches instead of leaving raw colour strings behind.
//!
//! The parser is pure: it returns byte ranges and RGB components and never
//! touches the terminal. Named colours are deliberately conservative so prose
//! like "the red car" stays plain text.

use std::ops::Range;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Rgba {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

impl Rgba {
    pub(crate) const fn new(r: u8, g: u8, b: u8) -> Self {
        Self { r, g, b }
    }

    /// Relative brightness (Rec. 601 luma) used to pick a readable foreground.
    pub(crate) fn luminance(self) -> u32 {
        (u32::from(self.r) * 299 + u32::from(self.g) * 587 + u32::from(self.b) * 114) / 1000
    }

    pub(crate) fn is_light(self) -> bool {
        self.luminance() > 128
    }
}

/// CSS named colours recognised in prose and inline code. Kept to common
/// names with their standard `#rrggbb` values.
pub(crate) const NAMED_COLORS: &[(&str, u32)] = &[
    ("black", 0x000000),
    ("white", 0xffffff),
    ("red", 0xff0000),
    ("green", 0x008000),
    ("blue", 0x0000ff),
    ("yellow", 0xffff00),
    ("orange", 0xffa500),
    ("purple", 0x800080),
    ("pink", 0xffc0cb),
    ("gray", 0x808080),
    ("grey", 0x808080),
    ("cyan", 0x00ffff),
    ("magenta", 0xff00ff),
    ("lime", 0x00ff00),
    ("navy", 0x000080),
    ("teal", 0x008080),
    ("maroon", 0x800000),
    ("olive", 0x808000),
    ("silver", 0xc0c0c0),
    ("aqua", 0x00ffff),
    ("fuchsia", 0xff00ff),
    ("brown", 0xa52a2a),
    ("gold", 0xffd700),
    ("indigo", 0x4b0082),
    ("violet", 0xee82ee),
    ("coral", 0xff7f50),
    ("crimson", 0xdc143c),
    ("salmon", 0xfa8072),
    ("khaki", 0xf0e68c),
    ("plum", 0xdda0dd),
    ("orchid", 0xda70d6),
    ("turquoise", 0x40e0d0),
    ("tan", 0xd2b48c),
    ("beige", 0xf5f5dc),
    ("ivory", 0xfffff0),
    ("lavender", 0xe6e6fa),
    ("lightblue", 0xadd8e6),
    ("lightgreen", 0x90ee90),
    ("lightgray", 0xd3d3d3),
    ("lightgrey", 0xd3d3d3),
    ("darkgray", 0xa9a9a9),
    ("darkgrey", 0xa9a9a9),
    ("darkblue", 0x00008b),
    ("darkgreen", 0x006400),
    ("darkred", 0x8b0000),
    ("skyblue", 0x87ceeb),
    ("steelblue", 0x4682b4),
    ("tomato", 0xff6347),
    ("wheat", 0xf5deb3),
    ("chocolate", 0xd2691e),
    ("slategray", 0x708090),
    ("whitesmoke", 0xf5f5f5),
    ("gainsboro", 0xdcdcdc),
];

fn from_hex(value: u32) -> Rgba {
    Rgba::new(
        ((value >> 16) & 0xff) as u8,
        ((value >> 8) & 0xff) as u8,
        (value & 0xff) as u8,
    )
}

fn named_rgb(name: &str) -> Option<Rgba> {
    NAMED_COLORS
        .iter()
        .find(|(candidate, _)| *candidate == name)
        .map(|(_, value)| from_hex(*value))
}

/// True when `ch` can be part of an identifier/number, used for hex and
/// function boundaries.
fn is_word_char(ch: char) -> bool {
    ch.is_alphanumeric() || ch == '_'
}

/// Parse the hex digits of `#RGB`, `#RRGGBB` or `#RRGGBBAA` at `start` (which
/// points at `#`). The 8-digit form ignores alpha.
fn parse_hex_at(text: &str, start: usize) -> Option<(Range<usize>, Rgba)> {
    let bytes = text.as_bytes();
    let mut end = start + 1;
    while end < bytes.len() && bytes[end].is_ascii_hexdigit() {
        end += 1;
    }
    let len = end - (start + 1);
    if !matches!(len, 3 | 6 | 8) {
        return None;
    }
    // A trailing word character means this was a longer token such as
    // `#abcg` or `#1234567`, not a colour.
    if let Some(next) = text[end..].chars().next() {
        if is_word_char(next) {
            return None;
        }
    }
    let digits = &text[start + 1..end];
    let value = u32::from_str_radix(digits, 16).ok()?;
    let rgb = if len == 3 {
        let r = ((value >> 8) & 0xf) as u8;
        let g = ((value >> 4) & 0xf) as u8;
        let b = (value & 0xf) as u8;
        Rgba::new(r * 17, g * 17, b * 17)
    } else {
        from_hex(value >> if len == 8 { 8 } else { 0 })
    };
    Some((start..end, rgb))
}

/// Parse a function call starting at `start` (`rgb`, `rgba`, `hsl` or `hsla`)
/// and return its byte range and colour.
fn parse_function_at(text: &str, start: usize) -> Option<(Range<usize>, Rgba)> {
    let rest = &text[start..];
    let lower: String = rest
        .chars()
        .take(5)
        .collect::<String>()
        .to_ascii_lowercase();
    let name_len = if lower.starts_with("rgba(") || lower.starts_with("hsla(") {
        5
    } else if lower.starts_with("rgb(") || lower.starts_with("hsl(") {
        4
    } else {
        return None;
    };
    let name = &lower[..name_len];
    let open = start + name_len - 1;
    if text.as_bytes().get(open) != Some(&b'(') {
        return None;
    }
    // Bound the scan so a stray unclosed `rgb(` cannot eat the paragraph.
    let close_rel = text[open + 1..]
        .char_indices()
        .take(64)
        .find_map(|(offset, ch)| {
            if ch == ')' {
                Some(open + 1 + offset)
            } else {
                None
            }
        })?;
    let inner = &text[open + 1..close_rel];
    let rgb = match name {
        "rgb(" | "rgba(" => parse_rgb_args(inner, name == "rgba(")?,
        "hsl(" | "hsla(" => parse_hsl_args(inner, name == "hsla(")?,
        _ => return None,
    };
    Some((start..close_rel + 1, rgb))
}

fn parse_rgb_args(inner: &str, alpha: bool) -> Option<Rgba> {
    let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
    let expected = if alpha { 4 } else { 3 };
    if parts.len() != expected {
        return None;
    }
    let channel = |part: &str| -> Option<u8> {
        if part.is_empty() || part.starts_with(['+', '-']) {
            return None;
        }
        let value: u32 = part.parse().ok()?;
        (value <= 255).then_some(value as u8)
    };
    let r = channel(parts[0])?;
    let g = channel(parts[1])?;
    let b = channel(parts[2])?;
    if alpha {
        let a: f32 = parts[3].parse().ok()?;
        if !(0.0..=1.0).contains(&a) {
            return None;
        }
    }
    Some(Rgba::new(r, g, b))
}

fn parse_hsl_args(inner: &str, alpha: bool) -> Option<Rgba> {
    let parts: Vec<&str> = inner.split(',').map(str::trim).collect();
    let expected = if alpha { 4 } else { 3 };
    if parts.len() != expected {
        return None;
    }
    let degrees = |part: &str| -> Option<f32> {
        let value = part.strip_suffix("deg").unwrap_or(part).trim();
        let parsed: f32 = value.parse().ok()?;
        (0.0..=360.0).contains(&parsed).then_some(parsed)
    };
    let percent = |part: &str| -> Option<f32> {
        let value = part.strip_suffix('%').unwrap_or(part).trim();
        let parsed: f32 = value.parse().ok()?;
        (0.0..=100.0).contains(&parsed).then_some(parsed / 100.0)
    };
    let h = degrees(parts[0])?;
    let s = percent(parts[1])?;
    let l = percent(parts[2])?;
    if alpha {
        let a: f32 = parts[3].parse().ok()?;
        if !(0.0..=1.0).contains(&a) {
            return None;
        }
    }
    Some(hsl_to_rgb(h, s, l))
}

fn hsl_to_rgb(h: f32, s: f32, l: f32) -> Rgba {
    let c = (1.0 - (2.0 * l - 1.0).abs()) * s;
    let x = c * (1.0 - ((h / 60.0) % 2.0 - 1.0).abs());
    let m = l - c / 2.0;
    let sector = (h as u32) % 360 / 60;
    let (r, g, b) = match sector {
        0 => (c, x, 0.0),
        1 => (x, c, 0.0),
        2 => (0.0, c, x),
        3 => (0.0, x, c),
        4 => (x, 0.0, c),
        _ => (c, 0.0, x),
    };
    let to_u8 = |value: f32| ((value + m) * 255.0).round().clamp(0.0, 255.0) as u8;
    Rgba::new(to_u8(r), to_u8(g), to_u8(b))
}

/// A colour expression found in text with its byte range.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ColorToken {
    pub range: Range<usize>,
    pub color: Rgba,
    /// True when this came from an explicit expression (`#hex`, `rgb()`,
    /// `hsl()`), false for a named colour (which is only recognised in
    /// colour-like contexts).
    pub explicit: bool,
}

/// Find colour tokens in plain text or inline code.
///
/// Explicit forms (`#hex`, `rgb()`, `hsl()`) need no context. Named colours
/// are only recognised when the whole stripped text is the name (inline code
/// like `green`), or when at least two colour names appear separated by
/// `/`, `,`, `|` or whitespace as a list (like `green/yellow/orange/red`).
pub(crate) fn find_color_tokens(text: &str) -> Vec<ColorToken> {
    let mut tokens = Vec::new();
    let bytes = text.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        let ch = text[index..].chars().next().unwrap();
        if ch == '#' && starts_token(text, index) {
            if let Some((range, color)) = parse_hex_at(text, index) {
                tokens.push(ColorToken {
                    color,
                    range: range.clone(),
                    explicit: true,
                });
                index = range.end;
                continue;
            }
        } else if (ch == 'r' || ch == 'R' || ch == 'h' || ch == 'H') && starts_token(text, index) {
            if let Some((range, color)) = parse_function_at(text, index) {
                tokens.push(ColorToken {
                    color,
                    range: range.clone(),
                    explicit: true,
                });
                index = range.end;
                continue;
            }
        }
        index += ch.len_utf8();
    }
    tokens.extend(scan_named_colors(text, &tokens));
    tokens.sort_by_key(|token| token.range.start);
    tokens
}

/// A token can start only when the preceding character cannot be part of a
/// larger identifier or URL path (`foo#abc`, `https://x/#abc`, `xrgb(...)`).
fn starts_token(text: &str, index: usize) -> bool {
    if index == 0 {
        return true;
    }
    let previous = text[..index].chars().next_back().unwrap();
    !(is_word_char(previous) || previous == '/' || previous == '#' || previous == '.')
}

/// Byte range of every whole-word occurrence of a CSS colour name.
fn named_occurrences(text: &str) -> Vec<ColorToken> {
    let mut out = Vec::new();
    let bytes = text.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        let ch = text[index..].chars().next().unwrap();
        if ch.is_ascii_alphabetic() {
            let start = index;
            let mut end = index;
            while end < bytes.len() && bytes[end].is_ascii_alphabetic() {
                end += 1;
            }
            let word = text[start..end].to_ascii_lowercase();
            if let Some(color) = named_rgb(&word) {
                out.push(ColorToken {
                    color,
                    range: start..end,
                    explicit: false,
                });
            }
            index = end;
            continue;
        }
        index += ch.len_utf8();
    }
    out
}

/// Recognise named colours only in colour-like contexts:
/// - two or more names form a list separated by `/`, `,`, `|`, `-` or
///   whitespace (like `green/yellow/orange/red`);
/// - an explicit token is present and a single name is directly followed by
///   it (a caption such as `khaki #2e3440`).
///
/// Isolated prose words like "the red car" stay unstyled.
fn scan_named_colors(text: &str, explicit: &[ColorToken]) -> Vec<ColorToken> {
    let occurrences = named_occurrences(text);
    let mut out: Vec<ColorToken> = Vec::new();
    let mut run: Vec<ColorToken> = Vec::new();
    for token in &occurrences {
        if let Some(previous) = run.last() {
            let gap = &text[previous.range.end..token.range.start];
            let separator = !gap.is_empty()
                && gap
                    .chars()
                    .all(|ch| matches!(ch, '/' | ',' | '|' | ' ' | '\t' | '-' | '\u{00b7}'));
            if !separator {
                if run.len() >= 2 {
                    out.extend(std::mem::take(&mut run));
                } else {
                    run.clear();
                }
            }
        }
        run.push(token.clone());
    }
    if run.len() >= 2 {
        out.extend(run);
    }
    if !out.is_empty() {
        out.sort_by_key(|token| token.range.start);
        return out;
    }
    if !explicit.is_empty() {
        for token in occurrences {
            if explicit
                .iter()
                .any(|e| e.range.start < token.range.end && e.range.end > token.range.start)
            {
                continue;
            }
            let after = text[token.range.end..].trim_start();
            let lower = after.to_ascii_lowercase();
            if after.starts_with('#') || lower.starts_with("rgb(") || lower.starts_with("hsl(") {
                return vec![token];
            }
        }
    }
    Vec::new()
}

/// Tokens inside an inline code span: identical to [`find_color_tokens`],
/// except that a span containing exactly one CSS colour name (`red`, `green`)
/// counts as a colour because the author marked it as code.
pub(crate) fn find_code_tokens(text: &str) -> Vec<ColorToken> {
    let trimmed = text.trim();
    if !trimmed.is_empty() {
        let lower = trimmed.to_ascii_lowercase();
        if let Some(color) = named_rgb(&lower) {
            let offset = text.find(trimmed).unwrap_or(0);
            return vec![ColorToken {
                color,
                range: offset..offset + trimmed.len(),
                explicit: false,
            }];
        }
    }
    find_color_tokens(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn colors(text: &str) -> Vec<(String, Rgba)> {
        find_color_tokens(text)
            .into_iter()
            .map(|token| (text[token.range].to_string(), token.color))
            .collect()
    }

    fn code_colors(text: &str) -> Vec<(String, Rgba)> {
        find_code_tokens(text)
            .into_iter()
            .map(|token| (text[token.range].to_string(), token.color))
            .collect()
    }

    #[test]
    fn parses_hex_rgb_hsl_and_rejects_invalid_forms() {
        assert_eq!(
            colors("#2e3440"),
            vec![("#2e3440".into(), Rgba::new(46, 52, 64))]
        );
        assert_eq!(
            colors("#abc"),
            vec![("#abc".into(), Rgba::new(170, 187, 204))]
        );
        assert_eq!(
            colors("#a3be8cff"),
            vec![("#a3be8cff".into(), Rgba::new(163, 190, 140))]
        );
        assert_eq!(
            colors("rgb(255, 0, 0)"),
            vec![("rgb(255, 0, 0)".into(), Rgba::new(255, 0, 0))]
        );
        assert_eq!(
            colors("hsl(120, 100%, 50%)"),
            vec![("hsl(120, 100%, 50%)".into(), Rgba::new(0, 255, 0))]
        );
        assert!(
            colors("#12345").is_empty(),
            "five hex digits are not a colour"
        );
        assert!(colors("#ggg").is_empty(), "non-hex digits are not a colour");
        assert!(colors("rgb(300,0,0)").is_empty(), "out of range");
        assert!(colors("rgb(1, 2)").is_empty(), "missing channel");
        assert!(colors("hsl(120, 200%, 50%)").is_empty(), "percent over 100");
    }

    #[test]
    fn rejects_url_fragments_identifiers_and_rust_attributes() {
        assert!(colors("https://x/#abc").is_empty(), "URL fragment");
        assert!(colors("foo#abc").is_empty(), "glued identifier");
        assert!(colors("#[derive(Debug)]").is_empty(), "attribute");
        assert!(colors("#include <stdio.h>").is_empty(), "preprocessor");
        assert!(colors("xrgb(1,2,3)").is_empty(), "glued function");
        assert_eq!(
            colors("see background #2e3440, panel #3b4252."),
            vec![
                ("#2e3440".into(), Rgba::new(46, 52, 64)),
                ("#3b4252".into(), Rgba::new(59, 66, 82))
            ]
        );
    }

    #[test]
    fn named_colors_only_in_colour_contexts() {
        assert!(colors("the red car").is_empty(), "plain prose stays plain");
        assert!(colors("green").is_empty(), "single word alone");
        assert_eq!(
            colors("green/yellow/orange/red"),
            vec![
                ("green".into(), Rgba::new(0, 128, 0)),
                ("yellow".into(), Rgba::new(255, 255, 0)),
                ("orange".into(), Rgba::new(255, 165, 0)),
                ("red".into(), Rgba::new(255, 0, 0)),
            ]
        );
        assert!(colors("red").is_empty(), "a lone prose word stays plain");
        assert_eq!(
            code_colors("red"),
            vec![("red".into(), Rgba::new(255, 0, 0))],
            "a whole inline code span naming a colour is a swatch"
        );
        assert_eq!(
            colors("normal #e5e9f0"),
            vec![("#e5e9f0".into(), Rgba::new(229, 233, 240))],
            "an unknown caption word does not turn into a swatch"
        );
        assert_eq!(
            colors("khaki #2e3440"),
            vec![
                ("khaki".into(), Rgba::new(240, 230, 140)),
                ("#2e3440".into(), Rgba::new(46, 52, 64)),
            ]
        );
        assert_eq!(
            colors("the red car drove past #2e3440").len(),
            1,
            "prose words are not captions"
        );
    }

    #[test]
    fn luminance_picks_readable_ink() {
        assert!(!Rgba::new(46, 52, 64).is_light());
        assert!(Rgba::new(229, 233, 240).is_light());
    }
}
