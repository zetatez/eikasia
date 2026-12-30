//! Configurable global/TUI keymap.
//!
//! Vim editing keys stay in `editor.rs`. The shared defaults and `[keys]`
//! resolution live in `eikasia_core::keymap` so the web client uses the same
//! table; this module adapts the resolved map to crossterm events and adds the
//! TUI-only git-window overrides.

use std::collections::BTreeMap;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use eikasia_core::keymap::{
    KeyChord, KeyCode as CoreKeyCode, KeyModifiers as CoreKeyModifiers, Keymap,
};

pub use eikasia_core::keymap::KeyAction;

/// What `[keys]` decided for a key pressed in the git window.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GitKey {
    /// Run the action the window binds to this (possibly remapped) key.
    Act(KeyEvent),
    /// The action moved elsewhere, so this key does nothing any more.
    Blocked,
}

#[derive(Debug, Clone)]
pub struct Keybinds {
    keymap: Keymap,
    /// `[keys] git_<panel>_<action>` overrides for the git window.
    git: BTreeMap<String, KeyChord>,
}

/// Every key the git window reads, under the name config spells it. A panel
/// prefix scopes the ones that mean different things per panel (`s` stashes in
/// files and squashes in commits); a bare name is shared by all of them.
fn git_key_defaults() -> &'static BTreeMap<String, KeyChord> {
    static DEFAULTS: std::sync::OnceLock<BTreeMap<String, KeyChord>> = std::sync::OnceLock::new();
    DEFAULTS.get_or_init(build_git_key_defaults)
}

fn build_git_key_defaults() -> BTreeMap<String, KeyChord> {
    const SPECS: &[(&str, &str)] = &[
        ("close", "q"),
        ("escape", "Esc"),
        ("down", "j"),
        ("up", "k"),
        ("page_down", "Ctrl-f"),
        ("page_up", "Ctrl-b"),
        ("half_page_down", "Ctrl-e"),
        ("half_page_up", "Ctrl-y"),
        ("first", "Home"),
        ("last", "End"),
        ("next_panel", "]"),
        ("prev_panel", "["),
        ("band_next", "l"),
        ("band_prev", "h"),
        ("band_1", "1"),
        ("band_2", "2"),
        ("band_3", "3"),
        ("band_4", "4"),
        ("filter", "/"),
        ("help", "?"),
        ("enter", "Enter"),
        ("fold", "Tab"),
        ("open", "o"),
        ("select", "Space"),
        ("discard", "d"),
        ("copy", "C"),
        ("paste", "V"),
        ("refresh", "R"),
        ("fetch", "F"),
        ("push", "P"),
        ("undo", "z"),
        ("redo", "Ctrl-z"),
        ("half_screen", "+"),
        ("scroll_left", "H"),
        ("scroll_right", "L"),
        ("split_diff", "W"),
        ("increase_context", "}"),
        ("decrease_context", "{"),
        ("whole_file_context", "&"),
        ("files.commit", "c"),
        ("files.amend", "A"),
        ("files.stage_all", "a"),
        ("files.unstage", "u"),
        ("files.stash", "s"),
        ("files.stash_message", "S"),
        ("files.discard_all", "D"),
        ("files.range", "v"),
        ("files.edit", "e"),
        ("files.fetch", "f"),
        ("files.copy_path", "y"),
        ("files.ignore", "i"),
        ("files.flat", "`"),
        ("files.no_hooks", "w"),
        ("files.discard_menu", "x"),
        ("branches.checkout_name", "c"),
        ("branches.force_checkout", "F"),
        ("branches.rebase", "r"),
        ("branches.fast_forward", "f"),
        ("branches.upstream", "u"),
        ("branches.new", "n"),
        ("branches.rename", "R"),
        ("branches.merge", "M"),
        ("branches.tag", "T"),
        ("branches.delete", "d"),
        ("branches.previous", "-"),
        ("branches.move_to_new_branch", "N"),
        ("commits.reword", "r"),
        ("commits.reword_editor", "R"),
        ("commits.reset", "g"),
        ("commits.rebase_todo", "i"),
        ("commits.edit", "e"),
        ("commits.fixup_message", "c"),
        ("commits.squash", "s"),
        ("commits.fixup", "f"),
        ("commits.squash_above", "S"),
        ("commits.create_fixup", "F"),
        ("commits.pick", "p"),
        ("commits.amend", "A"),
        ("commits.tag", "T"),
        ("commits.revert", "t"),
        ("commits.drop", "d"),
        ("commits.rebase_options", "m"),
        ("stash.pop", "g"),
    ];
    SPECS
        .iter()
        .filter_map(|(name, spec)| KeyChord::parse(spec).map(|key| ((*name).to_string(), key)))
        .collect()
}

fn to_chord(key: KeyEvent) -> Option<KeyChord> {
    let code = match key.code {
        KeyCode::Char(ch) => CoreKeyCode::Char(ch),
        KeyCode::Tab => CoreKeyCode::Tab,
        KeyCode::BackTab => CoreKeyCode::BackTab,
        KeyCode::Enter => CoreKeyCode::Enter,
        KeyCode::Esc => CoreKeyCode::Esc,
        KeyCode::Backspace => CoreKeyCode::Backspace,
        KeyCode::Delete => CoreKeyCode::Delete,
        KeyCode::Insert => CoreKeyCode::Insert,
        KeyCode::Up => CoreKeyCode::Up,
        KeyCode::Down => CoreKeyCode::Down,
        KeyCode::Left => CoreKeyCode::Left,
        KeyCode::Right => CoreKeyCode::Right,
        KeyCode::Home => CoreKeyCode::Home,
        KeyCode::End => CoreKeyCode::End,
        KeyCode::PageUp => CoreKeyCode::PageUp,
        KeyCode::PageDown => CoreKeyCode::PageDown,
        KeyCode::F(number) => CoreKeyCode::F(number),
        _ => return None,
    };
    let mut modifiers = CoreKeyModifiers::NONE;
    if key.modifiers.contains(KeyModifiers::SHIFT) {
        modifiers = modifiers.union(CoreKeyModifiers::SHIFT);
    }
    if key.modifiers.contains(KeyModifiers::CONTROL) {
        modifiers = modifiers.union(CoreKeyModifiers::CONTROL);
    }
    if key.modifiers.contains(KeyModifiers::ALT) {
        modifiers = modifiers.union(CoreKeyModifiers::ALT);
    }
    Some(KeyChord::new(code, modifiers))
}

fn to_event(chord: KeyChord) -> KeyEvent {
    let code = match chord.code {
        CoreKeyCode::Char(ch) => KeyCode::Char(ch),
        CoreKeyCode::Tab => KeyCode::Tab,
        CoreKeyCode::BackTab => KeyCode::BackTab,
        CoreKeyCode::Enter => KeyCode::Enter,
        CoreKeyCode::Esc => KeyCode::Esc,
        CoreKeyCode::Backspace => KeyCode::Backspace,
        CoreKeyCode::Delete => KeyCode::Delete,
        CoreKeyCode::Insert => KeyCode::Insert,
        CoreKeyCode::Up => KeyCode::Up,
        CoreKeyCode::Down => KeyCode::Down,
        CoreKeyCode::Left => KeyCode::Left,
        CoreKeyCode::Right => KeyCode::Right,
        CoreKeyCode::Home => KeyCode::Home,
        CoreKeyCode::End => KeyCode::End,
        CoreKeyCode::PageUp => KeyCode::PageUp,
        CoreKeyCode::PageDown => KeyCode::PageDown,
        CoreKeyCode::F(number) => KeyCode::F(number),
    };
    let mut modifiers = KeyModifiers::NONE;
    if chord.modifiers.contains(CoreKeyModifiers::SHIFT) {
        modifiers |= KeyModifiers::SHIFT;
    }
    if chord.modifiers.contains(CoreKeyModifiers::CONTROL) {
        modifiers |= KeyModifiers::CONTROL;
    }
    if chord.modifiers.contains(CoreKeyModifiers::ALT) {
        modifiers |= KeyModifiers::ALT;
    }
    KeyEvent::new(code, modifiers)
}

impl Default for Keybinds {
    fn default() -> Self {
        Self {
            keymap: Keymap::default(),
            git: BTreeMap::new(),
        }
    }
}

impl Keybinds {
    /// Built-in defaults, then the `[keys]` overrides. Configuring an action
    /// replaces all of that action's default bindings; it does not add an alias.
    /// A value may list several comma-separated keys (`"Ctrl-c, Ctrl-d, Z"`), each
    /// getting its own scope. `leader` changes the leader prefix itself.
    pub fn from_config(config: &BTreeMap<String, String>) -> Self {
        // `git_<panel>_<action>` names a key of the git window; the panel is
        // optional and, when given, scopes it to that panel.
        let mut git = BTreeMap::new();
        for (name, spec) in config {
            let Some(action) = name
                .to_ascii_lowercase()
                .strip_prefix("git_")
                .map(str::to_string)
            else {
                continue;
            };
            if let Some(key) = KeyChord::parse(spec) {
                git.insert(action, key);
            }
        }
        Self {
            keymap: Keymap::from_config(config),
            git,
        }
    }

    /// How `[keys]` decides a git-window key before the window's own table.
    /// Config spells a panel action `git_files_commit`, so the dotted default
    /// name is looked up with its dot turned into an underscore.
    pub fn git_remap(&self, key: KeyEvent, panel: &str) -> GitKey {
        if self.git.is_empty() {
            return GitKey::Act(key);
        }
        let Some(chord) = to_chord(key) else {
            return GitKey::Act(key);
        };
        let panel = panel.to_ascii_lowercase();
        for (action, default) in git_key_defaults() {
            if let Some((scope, _)) = action.rsplit_once('.') {
                // `files.stash` moves the key inside that panel only; a bare
                // `undo` moves it everywhere.
                if scope != panel {
                    continue;
                }
            }
            match self.git.get(&action.replace('.', "_")) {
                Some(bound) if bound.matches(chord) => return GitKey::Act(to_event(*default)),
                // An override replaces its action: the key that used to run it
                // stops doing so, the way every other `[keys]` entry replaces
                // rather than aliases.
                Some(_) if default.matches(chord) => return GitKey::Blocked,
                _ => {}
            }
        }
        GitKey::Act(key)
    }

    /// A global action that works from every editor mode. Overlay handlers run
    /// first, so picker/help/approval keys keep priority.
    pub fn global_action(&self, key: KeyEvent) -> Option<KeyAction> {
        to_chord(key).and_then(|chord| self.keymap.global_action(chord))
    }

    /// A direct action shared by the transcript and the prompt's normal mode.
    pub fn normal_action(&self, key: KeyEvent) -> Option<KeyAction> {
        to_chord(key).and_then(|chord| self.keymap.normal_action(chord))
    }

    /// The action after a leader prefix.
    pub fn leader_action(&self, key: KeyEvent) -> Option<KeyAction> {
        to_chord(key).and_then(|chord| self.keymap.leader_action(chord))
    }

    /// Whether `key` is the hold-to-dictate binding. A custom binding may be a
    /// leader chord, which is consumed as it opens the microphone, so the
    /// release arrives after the prefix is gone and has to be matched against
    /// the chord table too.
    pub fn dictation_key(&self, key: KeyEvent) -> bool {
        to_chord(key).is_some_and(|chord| self.keymap.dictation_key(chord))
    }

    /// Whether `key` starts and stops dictation with one press each. Holding it
    /// auto-repeats, so repeats have to be ignored like the hold-to-dictate key.
    /// A rebind to a bare letter lands in normal scope, hence the second lookup.
    pub fn dictation_toggle_key(&self, key: KeyEvent) -> bool {
        to_chord(key).is_some_and(|chord| self.keymap.dictation_toggle_key(chord))
    }

    pub fn is_leader(&self, key: KeyEvent) -> bool {
        to_chord(key).is_some_and(|chord| self.keymap.is_leader(chord))
    }
}

/// Parse `Ctrl-x` (or the `C-x` shorthand), `S-Tab`, `A-Enter`, `Space`, `F2`, or a single character.
#[allow(dead_code)]
pub fn parse_key(spec: &str) -> Option<KeyEvent> {
    KeyChord::parse(spec).map(to_event)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(code: KeyCode, modifiers: KeyModifiers) -> KeyEvent {
        KeyEvent::new(code, modifiers)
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
        let binds = Keybinds::default();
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
        let binds = Keybinds::from_config(&config(&[("voice", "leader m")]));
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
        assert_eq!(Keybinds::default().leader_action(chord), None);
    }

    #[test]
    fn ctrl_aliases_keep_their_defaults() {
        let binds = Keybinds::default();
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
    fn git_window_keys_follow_the_keys_table() {
        // A panel action moves only inside that panel.
        let binds = Keybinds::from_config(&config(&[("git_files_commit", "C-n")]));
        assert_eq!(
            binds.git_remap(key(KeyCode::Char('n'), KeyModifiers::CONTROL), "files"),
            GitKey::Act(key(KeyCode::Char('c'), KeyModifiers::NONE))
        );
        // The built-in key stops running the action, instead of aliasing it.
        assert_eq!(
            binds.git_remap(key(KeyCode::Char('c'), KeyModifiers::NONE), "files"),
            GitKey::Blocked
        );
        // Another panel is untouched by that entry.
        assert_eq!(
            binds.git_remap(key(KeyCode::Char('n'), KeyModifiers::CONTROL), "branches"),
            GitKey::Act(key(KeyCode::Char('n'), KeyModifiers::CONTROL))
        );
        // A bare action moves everywhere.
        let binds = Keybinds::from_config(&config(&[("git_undo", "u")]));
        assert_eq!(
            binds.git_remap(key(KeyCode::Char('u'), KeyModifiers::NONE), "commits"),
            GitKey::Act(key(KeyCode::Char('z'), KeyModifiers::NONE))
        );
        // Diff context keys can move too, and stop running on their old key.
        let binds = Keybinds::from_config(&config(&[
            ("git_increase_context", "+"),
            ("git_decrease_context", ","),
            ("git_whole_file_context", "*"),
        ]));
        assert_eq!(
            binds.git_remap(key(KeyCode::Char('+'), KeyModifiers::NONE), "files"),
            GitKey::Act(key(KeyCode::Char('}'), KeyModifiers::NONE))
        );
        assert_eq!(
            binds.git_remap(key(KeyCode::Char('}'), KeyModifiers::NONE), "files"),
            GitKey::Blocked
        );
        assert_eq!(
            binds.git_remap(key(KeyCode::Char(','), KeyModifiers::NONE), "files"),
            GitKey::Act(key(KeyCode::Char('{'), KeyModifiers::NONE))
        );
        assert_eq!(
            binds.git_remap(key(KeyCode::Char('*'), KeyModifiers::NONE), "files"),
            GitKey::Act(key(KeyCode::Char('&'), KeyModifiers::NONE))
        );
        // With no git overrides the window keeps its own table.
        let binds = Keybinds::default();
        assert_eq!(
            binds.git_remap(key(KeyCode::Char('c'), KeyModifiers::NONE), "files"),
            GitKey::Act(key(KeyCode::Char('c'), KeyModifiers::NONE))
        );
    }

    #[test]
    fn config_replaces_defaults_instead_of_adding_aliases() {
        let binds = Keybinds::from_config(&config(&[("help", "F2")]));
        assert_eq!(
            binds.global_action(key(KeyCode::F(2), KeyModifiers::NONE)),
            Some(KeyAction::Help)
        );
        assert_eq!(
            binds.global_action(key(KeyCode::F(1), KeyModifiers::NONE)),
            None
        );

        let binds = Keybinds::from_config(&config(&[("sessions", "C-t")]));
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
        let binds = Keybinds::from_config(&config(&[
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
        let binds =
            Keybinds::from_config(&config(&[("leader", "C-b"), ("new_session", "leader N")]));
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
        let binds = Keybinds::from_config(&config(&[("new_session", "leader N, leader C-n")]));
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
        let binds = Keybinds::from_config(&config(&[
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
        let binds = Keybinds::from_config(&config(&[("quit", "o"), ("palette", "p")]));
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
}
