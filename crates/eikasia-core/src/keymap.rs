//! Shared configurable keymap for the TUI and the web client.
//!
//! The daemon resolves `[keys]` once with [`Keymap::from_config`] and sends the
//! serialized result to the web frontend, so both frontends match the same
//! defaults and the same overrides without duplicating the default table.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde::de::{self, Deserializer};
use serde::ser::{SerializeSeq, Serializer};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum KeyAction {
    Quit,
    Help,
    NewSession,
    NewWorktree,
    Sessions,
    Palette,
    Files,
    Grep,
    /// Toggle the `/stats` sidebar beside the panes.
    Stats,
    Models,
    Git,
    Processes,
    Inbox,
    Fork,
    Attention,
    Abort,
    NextSession,
    PrevSession,
    PaneNext,
    PanePrev,
    /// Slide a coordinator's overflowing worker strip one tile back.
    WorkersPrev,
    /// Slide it one tile forward.
    WorkersNext,
    ScrollDown,
    ScrollUp,
    PageDown,
    PageUp,
    Timeline,
    Todos,
    Undo,
    Redo,
    ClosePane,
    ModePicker,
    Colorscheme,
    LayoutRows,
    LayoutTabby,
    LayoutFibonacci,
    LayoutHacker,
    LayoutCycle,
    /// Search the project coordinators and open one.
    Coordinators,
    /// Toggle the workspace git changes panel beside the panes.
    GitChanges,
    CycleMode,
    CycleModeBack,
    CycleReasoning,
    /// Hold to dictate: the press opens the microphone, the release closes the
    /// utterance. Unbound by default; reachable through `[keys] voice`.
    Voice,
    /// Toggle dictation on and off, the same gesture as `/voice`.
    VoiceToggle,
    FocusTab(u8),
}

impl KeyAction {
    pub fn parse(name: &str) -> Option<Self> {
        let name = name.trim().to_ascii_lowercase().replace('-', "_");
        if let Some(index) = name
            .strip_prefix("tab_")
            .or_else(|| name.strip_prefix("focus_tab_"))
        {
            let index = index.parse::<u8>().ok()?;
            return (1..=9).contains(&index).then_some(Self::FocusTab(index));
        }
        Some(match name.as_str() {
            "quit" => Self::Quit,
            "help" => Self::Help,
            "new_session" | "new" => Self::NewSession,
            "new_worktree" => Self::NewWorktree,
            "sessions" | "new_pane" => Self::Sessions,
            "palette" | "commands" => Self::Palette,
            "files" | "fzf" => Self::Files,
            "grep" => Self::Grep,
            "stats" | "status" => Self::Stats,
            "model" | "models" => Self::Models,
            "git" => Self::Git,
            "processes" | "ps" => Self::Processes,
            "inbox" | "approvals" => Self::Inbox,
            "fork" => Self::Fork,
            "attention" => Self::Attention,
            "abort" | "cancel" => Self::Abort,
            "next_session" => Self::NextSession,
            "prev_session" => Self::PrevSession,
            "pane_next" | "next_pane" => Self::PaneNext,
            "pane_prev" | "prev_pane" => Self::PanePrev,
            "workers_prev" | "worker_prev" => Self::WorkersPrev,
            "workers_next" | "worker_next" => Self::WorkersNext,
            "scroll_down" => Self::ScrollDown,
            "scroll_up" => Self::ScrollUp,
            "page_down" => Self::PageDown,
            "page_up" => Self::PageUp,
            "timeline" => Self::Timeline,
            "todos" => Self::Todos,
            "undo" => Self::Undo,
            "redo" => Self::Redo,
            "close_pane" => Self::ClosePane,
            "mode" | "perm" => Self::ModePicker,
            "colorscheme" | "theme" => Self::Colorscheme,
            "layout_rows" | "layout_horizontal" | "layout_stack_hori" => Self::LayoutRows,
            "layout_tabby" => Self::LayoutTabby,
            "layout_fibonacci" => Self::LayoutFibonacci,
            "layout_hacker" => Self::LayoutHacker,
            "layout_cycle" => Self::LayoutCycle,
            "coordinators" | "coordinator" | "project_coordinator" => Self::Coordinators,
            "git_changes" | "sidebar" | "files_tree" | "tree" => Self::GitChanges,
            "cycle_mode" | "toggle_mode" => Self::CycleMode,
            "cycle_mode_back" => Self::CycleModeBack,
            "cycle_reasoning" | "reasoning" => Self::CycleReasoning,
            "voice" | "dictate" => Self::Voice,
            "voice_toggle" | "dictate_toggle" => Self::VoiceToggle,
            _ => return None,
        })
    }

    /// Canonical action name used on the wire and for diagnostics.
    pub fn name(self) -> String {
        match self {
            Self::Quit => "quit".into(),
            Self::Help => "help".into(),
            Self::NewSession => "new_session".into(),
            Self::NewWorktree => "new_worktree".into(),
            Self::Sessions => "sessions".into(),
            Self::Palette => "palette".into(),
            Self::Files => "files".into(),
            Self::Grep => "grep".into(),
            Self::Stats => "stats".into(),
            Self::Models => "models".into(),
            Self::Git => "git".into(),
            Self::Processes => "processes".into(),
            Self::Inbox => "inbox".into(),
            Self::Fork => "fork".into(),
            Self::Attention => "attention".into(),
            Self::Abort => "abort".into(),
            Self::NextSession => "next_session".into(),
            Self::PrevSession => "prev_session".into(),
            Self::PaneNext => "pane_next".into(),
            Self::PanePrev => "pane_prev".into(),
            Self::WorkersPrev => "workers_prev".into(),
            Self::WorkersNext => "workers_next".into(),
            Self::ScrollDown => "scroll_down".into(),
            Self::ScrollUp => "scroll_up".into(),
            Self::PageDown => "page_down".into(),
            Self::PageUp => "page_up".into(),
            Self::Timeline => "timeline".into(),
            Self::Todos => "todos".into(),
            Self::Undo => "undo".into(),
            Self::Redo => "redo".into(),
            Self::ClosePane => "close_pane".into(),
            Self::ModePicker => "mode".into(),
            Self::Colorscheme => "colorscheme".into(),
            Self::LayoutRows => "layout_rows".into(),
            Self::LayoutTabby => "layout_tabby".into(),
            Self::LayoutFibonacci => "layout_fibonacci".into(),
            Self::LayoutHacker => "layout_hacker".into(),
            Self::LayoutCycle => "layout_cycle".into(),
            Self::Coordinators => "coordinators".into(),
            Self::GitChanges => "git_changes".into(),
            Self::CycleMode => "cycle_mode".into(),
            Self::CycleModeBack => "cycle_mode_back".into(),
            Self::CycleReasoning => "cycle_reasoning".into(),
            Self::Voice => "voice".into(),
            Self::VoiceToggle => "voice_toggle".into(),
            Self::FocusTab(index) => format!("tab_{index}"),
        }
    }

    /// Actions that must keep working while the prompt is in insert mode need
    /// a global binding. Everything else is safe to expose in normal/transcript
    /// mode only.
    pub fn primary_scope(self) -> KeyScope {
        match self {
            Self::Quit
            | Self::Help
            | Self::Sessions
            | Self::Models
            | Self::Timeline
            | Self::Palette
            | Self::CycleReasoning
            | Self::Voice
            | Self::VoiceToggle
            | Self::FocusTab(_) => KeyScope::Global,
            _ => KeyScope::Normal,
        }
    }
}

impl Serialize for KeyAction {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.name())
    }
}

impl<'de> Deserialize<'de> for KeyAction {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let name = String::deserialize(deserializer)?;
        Self::parse(&name).ok_or_else(|| de::Error::custom(format!("unknown key action {name:?}")))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyScope {
    Global,
    Normal,
}

/// The subset of key modifiers understood by key configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub struct KeyModifiers(u8);

impl KeyModifiers {
    pub const NONE: Self = Self(0);
    pub const SHIFT: Self = Self(1);
    pub const CONTROL: Self = Self(2);
    pub const ALT: Self = Self(4);

    pub const fn bits(self) -> u8 {
        self.0
    }

    pub const fn contains(self, other: Self) -> bool {
        self.0 & other.0 == other.0
    }

    pub const fn intersects(self, other: Self) -> bool {
        self.0 & other.0 != 0
    }

    pub const fn union(self, other: Self) -> Self {
        Self(self.0 | other.0)
    }

    pub const fn difference(self, other: Self) -> Self {
        Self(self.0 & !other.0)
    }
}

impl Serialize for KeyModifiers {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut seq = serializer.serialize_seq(None)?;
        if self.contains(Self::SHIFT) {
            seq.serialize_element("shift")?;
        }
        if self.contains(Self::CONTROL) {
            seq.serialize_element("control")?;
        }
        if self.contains(Self::ALT) {
            seq.serialize_element("alt")?;
        }
        seq.end()
    }
}

impl<'de> Deserialize<'de> for KeyModifiers {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let names = Vec::<String>::deserialize(deserializer)?;
        let mut modifiers = Self::NONE;
        for name in names {
            modifiers = modifiers.union(match name.as_str() {
                "shift" => Self::SHIFT,
                "control" | "ctrl" => Self::CONTROL,
                "alt" => Self::ALT,
                other => return Err(de::Error::custom(format!("unknown key modifier {other:?}"))),
            });
        }
        Ok(modifiers)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KeyCode {
    Char(char),
    Tab,
    BackTab,
    Enter,
    Esc,
    Backspace,
    Delete,
    Insert,
    Up,
    Down,
    Left,
    Right,
    Home,
    End,
    PageUp,
    PageDown,
    F(u8),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct KeyChord {
    pub code: KeyCode,
    pub modifiers: KeyModifiers,
}

impl KeyChord {
    pub const fn new(code: KeyCode, modifiers: KeyModifiers) -> Self {
        Self { code, modifiers }
    }

    /// Parse `Ctrl-x` (or the `C-x` shorthand), `S-Tab`, `A-Enter`, `Space`,
    /// `F2`, or a single character.
    pub fn parse(spec: &str) -> Option<Self> {
        let spec = spec.trim();
        if spec.is_empty() {
            return None;
        }
        let mut modifiers = KeyModifiers::NONE;
        let mut parts: Vec<&str> = spec.split('-').collect();
        while parts.len() > 1 {
            let modifier = parts.remove(0);
            match modifier.to_ascii_lowercase().as_str() {
                "c" | "ctrl" => modifiers = modifiers.union(KeyModifiers::CONTROL),
                "s" | "shift" => modifiers = modifiers.union(KeyModifiers::SHIFT),
                "a" | "alt" | "m" => modifiers = modifiers.union(KeyModifiers::ALT),
                _ => return None,
            }
        }
        let token = parts[0];
        let code = match token.to_ascii_lowercase().as_str() {
            "space" => KeyCode::Char(' '),
            "tab" => KeyCode::Tab,
            "backtab" | "btab" => KeyCode::BackTab,
            "enter" | "return" => KeyCode::Enter,
            "esc" | "escape" => KeyCode::Esc,
            "backspace" => KeyCode::Backspace,
            "delete" | "del" => KeyCode::Delete,
            "insert" => KeyCode::Insert,
            "up" => KeyCode::Up,
            "down" => KeyCode::Down,
            "left" => KeyCode::Left,
            "right" => KeyCode::Right,
            "home" => KeyCode::Home,
            "end" => KeyCode::End,
            "pageup" | "pgup" => KeyCode::PageUp,
            "pagedown" | "pgdn" => KeyCode::PageDown,
            _ => {
                let lower = token.to_ascii_lowercase();
                if let Some(number) = lower.strip_prefix('f') {
                    if let Ok(number) = number.parse::<u8>() {
                        if (1..=12).contains(&number) {
                            return Some(Self::new(KeyCode::F(number), modifiers));
                        }
                    }
                }
                let mut chars = token.chars();
                let ch = chars.next()?;
                if chars.next().is_some() {
                    return None;
                }
                if ch.is_ascii_uppercase() && !modifiers.contains(KeyModifiers::SHIFT) {
                    modifiers = modifiers.union(KeyModifiers::SHIFT);
                }
                KeyCode::Char(ch)
            }
        };
        Some(Self::new(code, modifiers))
    }

    /// Match this bound chord against a pressed key.
    pub fn matches(self, key: Self) -> bool {
        if self.code != key.code {
            return false;
        }
        if matches!(self.code, KeyCode::Char(_)) {
            // Terminals disagree on whether shifted characters carry SHIFT. The
            // character itself already carries the shift state, so ignore it here.
            return self.modifiers.difference(KeyModifiers::SHIFT)
                == key.modifiers.difference(KeyModifiers::SHIFT);
        }
        // Some terminals report Shift-Tab as BackTab with SHIFT set.
        if self.code == KeyCode::BackTab {
            return true;
        }
        self.modifiers == key.modifiers
    }
}

impl Serialize for KeyChord {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut state = serializer.serialize_struct("KeyChord", 2)?;
        state.serialize_field("code", &self.code)?;
        state.serialize_field("modifiers", &self.modifiers)?;
        state.end()
    }
}

impl<'de> Deserialize<'de> for KeyChord {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Raw {
            code: KeyCode,
            modifiers: KeyModifiers,
        }
        let raw = Raw::deserialize(deserializer)?;
        Ok(Self::new(raw.code, raw.modifiers))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeyBinding {
    pub action: KeyAction,
    pub key: KeyChord,
    pub scope: KeyScope,
    pub leader: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Keymap {
    pub leader: KeyChord,
    pub bindings: Vec<KeyBinding>,
}

impl Default for Keymap {
    fn default() -> Self {
        Self {
            leader: KeyChord::parse("Space").expect("Space is a valid key"),
            bindings: default_bindings(),
        }
    }
}

impl Keymap {
    /// Built-in defaults, then the `[keys]` overrides. Configuring an action
    /// replaces all of that action's default bindings; it does not add an alias.
    /// A value may list several comma-separated keys (`"Ctrl-c, Ctrl-d, Z"`), each
    /// getting its own scope. `leader` changes the leader prefix itself.
    pub fn from_config(config: &BTreeMap<String, String>) -> Self {
        let mut leader = KeyChord::parse("Space").expect("Space is a valid key");
        if let Some(spec) = config
            .iter()
            .find(|(name, _)| name.eq_ignore_ascii_case("leader"))
            .map(|(_, spec)| spec)
        {
            if let Some(key) = KeyChord::parse(spec) {
                leader = key;
            }
        }

        let mut overridden = BTreeSet::new();
        let mut overrides = Vec::new();
        for (name, spec) in config {
            if name.eq_ignore_ascii_case("leader") {
                continue;
            }
            let Some(action) = KeyAction::parse(name) else {
                continue;
            };
            let bindings = parse_bindings(spec, action);
            if bindings.is_empty() {
                continue;
            }
            overridden.insert(action);
            overrides.extend(bindings);
        }

        let defaults = default_bindings()
            .into_iter()
            .filter(|binding| !overridden.contains(&binding.action));
        Self {
            leader,
            bindings: overrides.into_iter().chain(defaults).collect(),
        }
    }

    /// A global action that works from every editor mode. Overlay handlers run
    /// first, so picker/help/approval keys keep priority.
    pub fn global_action(&self, key: KeyChord) -> Option<KeyAction> {
        self.find(key, KeyScope::Global, false)
    }

    /// A direct action shared by the transcript and the prompt's normal mode.
    pub fn normal_action(&self, key: KeyChord) -> Option<KeyAction> {
        self.find(key, KeyScope::Normal, false)
    }

    /// The action after a leader prefix.
    pub fn leader_action(&self, key: KeyChord) -> Option<KeyAction> {
        self.find(key, KeyScope::Normal, true)
    }

    /// Whether `key` is the hold-to-dictate binding. A custom binding may be a
    /// leader chord, which is consumed as it opens the microphone, so the
    /// release arrives after the prefix is gone and has to be matched against
    /// the chord table too.
    pub fn dictation_key(&self, key: KeyChord) -> bool {
        self.global_action(key) == Some(KeyAction::Voice)
            || self.leader_action(key) == Some(KeyAction::Voice)
    }

    /// Whether `key` starts and stops dictation with one press each. Holding it
    /// auto-repeats, so repeats have to be ignored like the hold-to-dictate key.
    /// A rebind to a bare letter lands in normal scope, hence the second lookup.
    pub fn dictation_toggle_key(&self, key: KeyChord) -> bool {
        self.global_action(key) == Some(KeyAction::VoiceToggle)
            || self.normal_action(key) == Some(KeyAction::VoiceToggle)
    }

    pub fn is_leader(&self, key: KeyChord) -> bool {
        self.leader.matches(key)
    }

    fn find(&self, key: KeyChord, scope: KeyScope, leader: bool) -> Option<KeyAction> {
        self.bindings
            .iter()
            .find(|binding| {
                binding.scope == scope && binding.leader == leader && binding.key.matches(key)
            })
            .map(|binding| binding.action)
    }
}

impl fmt::Display for KeyChord {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.modifiers.contains(KeyModifiers::CONTROL) {
            f.write_str("Ctrl-")?;
        }
        if self.modifiers.contains(KeyModifiers::ALT) {
            f.write_str("Alt-")?;
        }
        if self.modifiers.contains(KeyModifiers::SHIFT) {
            match self.code {
                KeyCode::Char(ch) if ch.is_ascii_uppercase() => {}
                KeyCode::BackTab => return f.write_str("BackTab"),
                _ => f.write_str("Shift-")?,
            }
        }
        match self.code {
            KeyCode::Char(' ') => f.write_str("Space"),
            KeyCode::Char(ch) => write!(f, "{ch}"),
            KeyCode::Tab => f.write_str("Tab"),
            KeyCode::BackTab => f.write_str("BackTab"),
            KeyCode::Enter => f.write_str("Enter"),
            KeyCode::Esc => f.write_str("Esc"),
            KeyCode::Backspace => f.write_str("Backspace"),
            KeyCode::Delete => f.write_str("Delete"),
            KeyCode::Insert => f.write_str("Insert"),
            KeyCode::Up => f.write_str("Up"),
            KeyCode::Down => f.write_str("Down"),
            KeyCode::Left => f.write_str("Left"),
            KeyCode::Right => f.write_str("Right"),
            KeyCode::Home => f.write_str("Home"),
            KeyCode::End => f.write_str("End"),
            KeyCode::PageUp => f.write_str("PageUp"),
            KeyCode::PageDown => f.write_str("PageDown"),
            KeyCode::F(number) => write!(f, "F{number}"),
        }
    }
}

fn default_bindings() -> Vec<KeyBinding> {
    let mut bindings = Vec::new();

    push_direct(&mut bindings, KeyAction::Quit, "C-c", KeyScope::Global);
    push_direct(&mut bindings, KeyAction::Quit, "C-d", KeyScope::Global);
    push_direct(&mut bindings, KeyAction::Quit, "Z", KeyScope::Normal);
    push_direct(&mut bindings, KeyAction::Help, "F1", KeyScope::Global);
    push_direct(&mut bindings, KeyAction::Models, "C-/", KeyScope::Global);
    push_direct(&mut bindings, KeyAction::Models, "C-_", KeyScope::Global);
    push_direct(&mut bindings, KeyAction::Models, "C-7", KeyScope::Global);
    push_direct(
        &mut bindings,
        KeyAction::CycleReasoning,
        "C-t",
        KeyScope::Global,
    );
    // `Ctrl-m` toggles dictation from anywhere, including insert mode. The kitty
    // keyboard protocol is what keeps it from arriving as a bare carriage return.
    push_direct(
        &mut bindings,
        KeyAction::VoiceToggle,
        "C-m",
        KeyScope::Global,
    );
    for index in 1..=9 {
        // Ctrl-7 is the legacy encoding of Ctrl-/ on some terminals.
        if index != 7 {
            push_direct(
                &mut bindings,
                KeyAction::FocusTab(index),
                &format!("C-{index}"),
                KeyScope::Global,
            );
        }
    }

    // `Ctrl-g` toggles the git window from normal mode. It used to sit on the
    // leader as `Space g`, which put the most-used sidebar behind two keys.
    push_direct(
        &mut bindings,
        KeyAction::GitChanges,
        "C-g",
        KeyScope::Normal,
    );
    // The command palette is reachable while typing, not only from normal
    // mode: insert mode has no other use for Ctrl-P, and opening it must not
    // touch the draft. A configured bare letter is demoted back to normal
    // scope by `is_safe_binding`, so typing keeps working.
    push_direct(&mut bindings, KeyAction::Palette, "C-p", KeyScope::Global);
    push_direct(&mut bindings, KeyAction::PageUp, "PageUp", KeyScope::Normal);
    push_direct(&mut bindings, KeyAction::PageUp, "C-b", KeyScope::Normal);
    push_direct(&mut bindings, KeyAction::PageUp, "C-u", KeyScope::Normal);
    push_direct(
        &mut bindings,
        KeyAction::PageDown,
        "PageDown",
        KeyScope::Normal,
    );
    push_direct(&mut bindings, KeyAction::PageDown, "C-f", KeyScope::Normal);
    push_direct(&mut bindings, KeyAction::PanePrev, "<", KeyScope::Normal);
    push_direct(&mut bindings, KeyAction::PaneNext, ">", KeyScope::Normal);
    // A coordinator's worker row slides with the bracket keys when it cannot
    // show every tile; the wheel over the strip does the same.
    push_direct(&mut bindings, KeyAction::WorkersPrev, "[", KeyScope::Normal);
    push_direct(&mut bindings, KeyAction::WorkersNext, "]", KeyScope::Normal);
    push_direct(&mut bindings, KeyAction::CycleMode, "Tab", KeyScope::Normal);
    push_direct(
        &mut bindings,
        KeyAction::CycleModeBack,
        "BackTab",
        KeyScope::Normal,
    );
    push_direct(
        &mut bindings,
        KeyAction::CycleModeBack,
        "S-Tab",
        KeyScope::Normal,
    );
    push_direct(&mut bindings, KeyAction::ClosePane, "q", KeyScope::Normal);

    for (action, spec) in [
        (KeyAction::NewSession, "n"),
        (KeyAction::NewWorktree, "W"),
        (KeyAction::Sessions, "o"),
        // Dictation is `Ctrl-m` only; `[keys] voice` can still add a
        // hold-to-dictate key.
        (KeyAction::Files, "f"),
        (KeyAction::Grep, "s"),
        // `w` for the stats sidebar, next to the worktree chord.
        (KeyAction::Stats, "w"),
        (KeyAction::Timeline, "h"),
        (KeyAction::Processes, "b"),
        (KeyAction::Inbox, "a"),
        (KeyAction::Abort, "x"),
        (KeyAction::Colorscheme, "c"),
        (KeyAction::LayoutRows, "v"),
        (KeyAction::LayoutTabby, "t"),
        (KeyAction::LayoutFibonacci, "r"),
        (KeyAction::LayoutHacker, "d"),
        (KeyAction::LayoutCycle, "l"),
        // `p` opens the coordinator picker: search a project by name and jump
        // to the session that runs it.
        (KeyAction::Coordinators, "p"),
    ] {
        push_leader(&mut bindings, action, spec);
    }

    bindings
}

fn push_direct(bindings: &mut Vec<KeyBinding>, action: KeyAction, spec: &str, scope: KeyScope) {
    if let Some(key) = KeyChord::parse(spec) {
        bindings.push(KeyBinding {
            action,
            key,
            scope,
            leader: false,
        });
    }
}

fn push_leader(bindings: &mut Vec<KeyBinding>, action: KeyAction, spec: &str) {
    if let Some(key) = KeyChord::parse(spec) {
        bindings.push(KeyBinding {
            action,
            key,
            scope: KeyScope::Normal,
            leader: true,
        });
    }
}

fn parse_bindings(spec: &str, action: KeyAction) -> Vec<KeyBinding> {
    spec.split(',')
        .filter_map(|part| parse_binding(part, action))
        .collect()
}

fn parse_binding(spec: &str, action: KeyAction) -> Option<KeyBinding> {
    let spec = spec.trim();
    if spec.is_empty() {
        return None;
    }
    let mut parts = spec.split_whitespace();
    let first = parts.next()?;
    if let Some(second) = parts.next() {
        if parts.next().is_some() {
            return None;
        }
        if first.eq_ignore_ascii_case("leader") || first.eq_ignore_ascii_case("space") {
            let key = KeyChord::parse(second)?;
            return Some(KeyBinding {
                action,
                key,
                scope: KeyScope::Normal,
                leader: true,
            });
        }
        return None;
    }

    let key = KeyChord::parse(first)?;
    // A bare letter is only safe outside text entry. For actions that normally
    // work globally, demote a bare-letter override to normal/transcript mode
    // instead of swallowing typed input.
    let scope = if action.primary_scope() == KeyScope::Global && is_bare_letter(key) {
        KeyScope::Normal
    } else {
        action.primary_scope()
    };
    if scope == KeyScope::Global && !is_safe_binding(key) {
        return None;
    }
    Some(KeyBinding {
        action,
        key,
        scope,
        leader: false,
    })
}

/// Whether a configured binding is safe while the prompt is in insert mode.
/// Plain letters are reserved for typing; global actions need a modifier, a
/// named key, or punctuation such as `?` / `:`.
fn is_safe_binding(key: KeyChord) -> bool {
    match key.code {
        KeyCode::Char(ch) => {
            key.modifiers
                .intersects(KeyModifiers::CONTROL.union(KeyModifiers::ALT))
                || (!ch.is_ascii_alphanumeric() && !ch.is_whitespace())
        }
        _ => true,
    }
}

fn is_bare_letter(key: KeyChord) -> bool {
    matches!(key.code, KeyCode::Char(ch) if ch.is_ascii_alphabetic())
        && !key
            .modifiers
            .intersects(KeyModifiers::CONTROL.union(KeyModifiers::ALT))
}

/// Parse a key spec with the same grammar as `[keys]`.
pub fn parse_key(spec: &str) -> Option<KeyChord> {
    KeyChord::parse(spec)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(code: KeyCode, modifiers: KeyModifiers) -> KeyChord {
        KeyChord::new(code, modifiers)
    }

    fn config(entries: &[(&str, &str)]) -> BTreeMap<String, String> {
        entries
            .iter()
            .map(|(name, spec)| ((*name).to_string(), (*spec).to_string()))
            .collect()
    }

    #[test]
    fn parses_modifiers_and_named_keys() {
        assert_eq!(
            parse_key("q"),
            Some(key(KeyCode::Char('q'), KeyModifiers::NONE))
        );
        assert_eq!(
            parse_key("C-x"),
            Some(key(KeyCode::Char('x'), KeyModifiers::CONTROL))
        );
        assert_eq!(
            parse_key("Ctrl-x"),
            Some(key(KeyCode::Char('x'), KeyModifiers::CONTROL))
        );
        assert_eq!(
            parse_key("S-Tab"),
            Some(key(KeyCode::Tab, KeyModifiers::SHIFT))
        );
        assert_eq!(
            parse_key("F1"),
            Some(key(KeyCode::F(1), KeyModifiers::NONE))
        );
        assert_eq!(
            parse_key("C-/"),
            Some(key(KeyCode::Char('/'), KeyModifiers::CONTROL))
        );
        assert_eq!(parse_key("not-a-key"), None);
    }

    #[test]
    fn defaults_cover_global_normal_and_leader_actions() {
        let binds = Keymap::default();
        assert_eq!(
            binds.global_action(key(KeyCode::Char('c'), KeyModifiers::CONTROL)),
            Some(KeyAction::Quit)
        );
        // `Space m` is unbound: `Ctrl-m` is the dictation key, and a
        // hold-to-dictate chord has to be opted into with `[keys] voice`.
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('m'), KeyModifiers::NONE)),
            None
        );
        assert!(!binds.dictation_key(key(KeyCode::Char('m'), KeyModifiers::NONE)));
        assert_eq!(
            binds.global_action(key(KeyCode::Char('o'), KeyModifiers::CONTROL)),
            None
        );
        assert_eq!(
            binds.global_action(key(KeyCode::Char('m'), KeyModifiers::CONTROL)),
            Some(KeyAction::VoiceToggle)
        );
        // Toggling is not hold-to-dictate, so its release must not stop capture.
        assert!(!binds.dictation_key(key(KeyCode::Char('m'), KeyModifiers::CONTROL)));
        assert_eq!(
            binds.global_action(key(KeyCode::Char('g'), KeyModifiers::CONTROL)),
            None
        );
        assert_eq!(
            binds.global_action(key(KeyCode::Backspace, KeyModifiers::CONTROL)),
            None
        );
        // The palette opens from every prompt mode, insert included, so it is a
        // global action rather than a normal-mode one.
        assert_eq!(
            binds.global_action(key(KeyCode::Char('p'), KeyModifiers::CONTROL)),
            Some(KeyAction::Palette)
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('p'), KeyModifiers::CONTROL)),
            None
        );
        // `Ctrl-g` toggles the git window, and only from normal mode: insert
        // mode keeps the editor's own chords.
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('g'), KeyModifiers::CONTROL)),
            Some(KeyAction::GitChanges)
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('e'), KeyModifiers::CONTROL)),
            None
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('q'), KeyModifiers::NONE)),
            Some(KeyAction::ClosePane)
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('Z'), KeyModifiers::SHIFT)),
            Some(KeyAction::Quit)
        );
        assert!(binds.is_leader(key(KeyCode::Char(' '), KeyModifiers::NONE)));
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('n'), KeyModifiers::NONE)),
            Some(KeyAction::NewSession)
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('W'), KeyModifiers::NONE)),
            Some(KeyAction::NewWorktree)
        );
        // `Space s` opens the content search and `Space w` the stats sidebar;
        // the git window moved to `Ctrl-g`, so the leader has no `g`.
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('g'), KeyModifiers::NONE)),
            None,
            "`leader g` no longer opens the git window"
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('o'), KeyModifiers::NONE)),
            Some(KeyAction::Sessions)
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('s'), KeyModifiers::NONE)),
            Some(KeyAction::Grep),
            "`leader s` opens the content search"
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('w'), KeyModifiers::NONE)),
            Some(KeyAction::Stats),
            "`leader w` opens the stats sidebar"
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('e'), KeyModifiers::NONE)),
            None,
            "`leader e` stays unbound"
        );
        // `Space p` searches the project coordinators; subagents stay behind
        // `/subagents`.
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('p'), KeyModifiers::NONE)),
            Some(KeyAction::Coordinators),
            "`leader p` opens the coordinator picker"
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('c'), KeyModifiers::NONE)),
            Some(KeyAction::Colorscheme)
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('i'), KeyModifiers::NONE)),
            None
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('h'), KeyModifiers::NONE)),
            Some(KeyAction::Timeline)
        );
        // The git picker has no chord of its own: bind the `git` action to a
        // leader chord to reach it, and `Ctrl-g` belongs to the git window.
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('G'), KeyModifiers::SHIFT)),
            None
        );
    }

    /// The default table leaves hold-to-dictate unbound, and `[keys] voice`
    /// is the only way back: the same chord resolves to `Voice` once set.
    #[test]
    fn an_explicit_voice_chord_reaches_hold_to_dictate() {
        let chord = key(KeyCode::Char('m'), KeyModifiers::NONE);
        let binds = Keymap::from_config(&config(&[("voice", "leader m")]));
        assert_eq!(
            binds.leader_action(chord),
            Some(KeyAction::Voice),
            "`voice = \"leader m\"` must bind the leader chord"
        );
        // The release half of hold-to-dictate is matched through the same
        // chord table, so both lookups have to agree.
        assert!(binds.dictation_key(chord));

        // Guard the assertion above: without the override the chord is free,
        // so this test cannot pass on the default table alone.
        assert_eq!(Keymap::default().leader_action(chord), None);
    }

    #[test]
    fn ctrl_aliases_keep_their_defaults() {
        let binds = Keymap::default();
        for code in [KeyCode::Char('/'), KeyCode::Char('_'), KeyCode::Char('7')] {
            assert_eq!(
                binds.global_action(key(code, KeyModifiers::CONTROL)),
                Some(KeyAction::Models)
            );
        }
        assert_eq!(
            binds.global_action(key(KeyCode::Char('2'), KeyModifiers::CONTROL)),
            Some(KeyAction::FocusTab(2))
        );
        assert_eq!(
            binds.global_action(key(KeyCode::Char('7'), KeyModifiers::CONTROL)),
            Some(KeyAction::Models)
        );
    }

    #[test]
    fn config_replaces_defaults_instead_of_adding_aliases() {
        let binds = Keymap::from_config(&config(&[("help", "F2")]));
        assert_eq!(
            binds.global_action(key(KeyCode::F(2), KeyModifiers::NONE)),
            Some(KeyAction::Help)
        );
        assert_eq!(
            binds.global_action(key(KeyCode::F(1), KeyModifiers::NONE)),
            None
        );

        let binds = Keymap::from_config(&config(&[("sessions", "C-t")]));
        assert_eq!(
            binds.global_action(key(KeyCode::Char('t'), KeyModifiers::CONTROL)),
            Some(KeyAction::Sessions)
        );
        assert_eq!(
            binds.global_action(key(KeyCode::Char('h'), KeyModifiers::CONTROL)),
            None
        );
    }

    #[test]
    fn config_accepts_multiple_comma_separated_bindings() {
        let binds = Keymap::from_config(&config(&[
            ("help", "F2, F3, not-a-key"),
            ("quit", "C-q, Z"),
        ]));
        assert_eq!(
            binds.global_action(key(KeyCode::F(2), KeyModifiers::NONE)),
            Some(KeyAction::Help)
        );
        assert_eq!(
            binds.global_action(key(KeyCode::F(3), KeyModifiers::NONE)),
            Some(KeyAction::Help)
        );
        // Invalid entries are skipped, and the action's defaults are replaced.
        assert_eq!(
            binds.global_action(key(KeyCode::F(1), KeyModifiers::NONE)),
            None
        );
        assert_eq!(
            binds.global_action(key(KeyCode::Char('q'), KeyModifiers::CONTROL)),
            Some(KeyAction::Quit)
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('Z'), KeyModifiers::SHIFT)),
            Some(KeyAction::Quit)
        );
        assert_eq!(
            binds.global_action(key(KeyCode::Char('c'), KeyModifiers::CONTROL)),
            None
        );
    }

    #[test]
    fn leader_prefix_and_chords_are_configurable() {
        let binds = Keymap::from_config(&config(&[("leader", "C-b"), ("new_session", "leader N")]));
        assert!(binds.is_leader(key(KeyCode::Char('b'), KeyModifiers::CONTROL)));
        assert!(!binds.is_leader(key(KeyCode::Char(' '), KeyModifiers::NONE)));
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('N'), KeyModifiers::NONE)),
            Some(KeyAction::NewSession)
        );
        // The default Space+n is replaced.
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('n'), KeyModifiers::NONE)),
            None
        );
    }

    #[test]
    fn leader_chords_accept_multiple_bindings() {
        let binds = Keymap::from_config(&config(&[("new_session", "leader N, leader C-n")]));
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('N'), KeyModifiers::NONE)),
            Some(KeyAction::NewSession)
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('n'), KeyModifiers::CONTROL)),
            Some(KeyAction::NewSession)
        );
        assert_eq!(
            binds.leader_action(key(KeyCode::Char('n'), KeyModifiers::NONE)),
            None
        );
    }

    #[test]
    fn bare_letters_are_allowed_in_normal_mode() {
        let binds = Keymap::from_config(&config(&[
            ("sessions", "o"),
            ("new_session", "P"),
            ("close_pane", "x"),
            ("palette", "C-o"),
        ]));
        assert_eq!(
            binds.global_action(key(KeyCode::Char('o'), KeyModifiers::NONE)),
            None
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('o'), KeyModifiers::NONE)),
            Some(KeyAction::Sessions)
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('P'), KeyModifiers::SHIFT)),
            Some(KeyAction::NewSession)
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('x'), KeyModifiers::NONE)),
            Some(KeyAction::ClosePane)
        );
        assert_eq!(
            binds.global_action(key(KeyCode::Char('o'), KeyModifiers::CONTROL)),
            Some(KeyAction::Palette)
        );
        // A configured palette key works while typing too.
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('o'), KeyModifiers::CONTROL)),
            None
        );
    }

    #[test]
    fn global_actions_reject_bare_letters_but_demote_them() {
        let binds = Keymap::from_config(&config(&[("quit", "o"), ("palette", "p")]));
        assert_eq!(
            binds.global_action(key(KeyCode::Char('o'), KeyModifiers::NONE)),
            None
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('o'), KeyModifiers::NONE)),
            Some(KeyAction::Quit)
        );
        // A bare-letter palette key stays out of insert mode; typing `p`
        // must never open the palette.
        assert_eq!(
            binds.global_action(key(KeyCode::Char('p'), KeyModifiers::NONE)),
            None
        );
        assert_eq!(
            binds.normal_action(key(KeyCode::Char('p'), KeyModifiers::NONE)),
            Some(KeyAction::Palette)
        );
        assert_eq!(
            binds.global_action(key(KeyCode::Char('c'), KeyModifiers::CONTROL)),
            None
        );
    }

    #[test]
    fn overlay_internal_actions_are_not_part_of_the_keymap() {
        assert_eq!(KeyAction::parse("picker_down"), None);
        assert_eq!(KeyAction::parse("approval_yes"), None);
    }

    #[test]
    fn the_retired_sidebar_name_still_parses() {
        assert_eq!(KeyAction::parse("sidebar"), Some(KeyAction::GitChanges));
        assert_eq!(KeyAction::parse("git_changes"), Some(KeyAction::GitChanges));
    }

    #[test]
    fn web_default_snapshot_is_in_sync() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../web/src/keymap.default.json"
        );
        let raw = std::fs::read_to_string(path).expect("web default keymap snapshot");
        let parsed: Keymap = serde_json::from_str(&raw).expect("valid snapshot");
        assert_eq!(parsed, Keymap::default());
    }

    #[test]
    fn serialized_actions_round_trip() {
        for action in [
            KeyAction::Quit,
            KeyAction::Palette,
            KeyAction::FocusTab(4),
            KeyAction::VoiceToggle,
            KeyAction::GitChanges,
        ] {
            let json = serde_json::to_string(&action).unwrap();
            let parsed: KeyAction = serde_json::from_str(&json).unwrap();
            assert_eq!(parsed, action);
        }
        let serialized = serde_json::to_value(Keymap::default()).unwrap();
        assert_eq!(
            serialized["leader"]["code"],
            serde_json::json!({"char": " "})
        );
        assert!(serialized["bindings"].as_array().unwrap().len() > 40);
    }
}
