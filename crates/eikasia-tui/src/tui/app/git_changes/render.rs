use super::*;

/// The cursor row's background: tinted harder while the window owns the keys
/// than while it waits in the background, so the window's focus is visible at a
/// glance instead of only on the border.
/// Every key the window answers, in the order the summary has always listed
/// them. `?` renders one picker row per entry, so search and the written guide
/// cannot drift apart.
pub(super) fn git_changes_help_rows(panel: Panel) -> Vec<(String, String)> {
    let mut rows: Vec<(String, String)> = vec![
        (panel.label().to_string(), panel.hint().to_string()),
        ("j k".into(), "down / up".into()),
        ("Ctrl-e/y".into(), "half a page down / up".into()),
        ("Ctrl-f/b".into(), "a page down / up · . , too".into()),
        ("< >".into(), "first / last row · Home End too".into()),
        ("h l".into(), "band above / below".into()),
        ("1 2 3 4 5".into(), "focus a band".into()),
        ("] [".into(), "next / previous panel in the band".into()),
        ("Tab".into(), "fold a directory".into()),
        ("- =".into(), "fold / unfold everything (files)".into()),
        (
            "/".into(),
            "filter the working tree: one tree, a staged path reads green and an unstaged one plain".into(),
        ),
        (
            "R".into(),
            "rescan · rename a branch · reword a commit in $EDITOR".into(),
        ),
        (
            "Enter".into(),
            "on a file: a line cursor over its diff · on a branch: check it out · elsewhere: open the text".into(),
        ),
        ("o".into(), "open the full text".into()),
        (
            "in the line cursor j k".into(),
            "move a line · g G first / last".into(),
        ),
        (
            "in the line cursor h l".into(),
            "previous / next hunk".into(),
        ),
        ("in the line cursor a".into(), "select the whole hunk".into()),
        (
            "in the line cursor Space s".into(),
            "stage · u unstage the line or the v range".into(),
        ),
        (
            "in the line cursor Esc q".into(),
            "back to the file list".into(),
        ),
        (
            "Space".into(),
            "select: stage (files) · check out a branch, commit or tag · apply a stash".into(),
        ),
        ("u".into(), "unstage · upstream menu (branches)".into()),
        (
            "x".into(),
            "discard the selection, after confirming".into(),
        ),
        (
            "d".into(),
            "discard menu (files) · drop a commit · delete a branch, tag or stash row".into(),
        ),
        (
            "a".into(),
            "stage everything, or unstage it all again".into(),
        ),
        (
            "D".into(),
            "reset menu: nuke the tree, discard either half, or soft / mixed / hard reset".into(),
        ),
        ("v".into(), "range select (files)".into()),
        ("c".into(), "commit (files) · copy a ref name · checkout by name (branches) · fixup message (commits)".into()),
        (
            "C".into(),
            "commit with the editor (files) · copy a commit".into(),
        ),
        (
            "V".into(),
            "paste a copied commit (commits, reflog)".into(),
        ),
        (
            "r".into(),
            "reword a commit · rebase onto a branch · refetch (files)".into(),
        ),
        ("M n".into(), "merge / create a branch".into()),
        (
            "T".into(),
            "tag the branch or commit under the cursor".into(),
        ),
        (
            "t".into(),
            "revert a commit with a new commit (commits)".into(),
        ),
        (
            "s f".into(),
            "squash / fixup a commit into the one below it".into(),
        ),
        (
            "p".into(),
            "cherry-pick the commit · prune missing worktrees · pull --ff-only".into(),
        ),
        (
            "A".into(),
            "amend the top commit with the staged changes".into(),
        ),
        (
            "g".into(),
            "reset menu: mixed / soft / hard (commits)".into(),
        ),
        (
            "i".into(),
            "interactive rebase from the commit · ignore the file (files)".into(),
        ),
        (
            "e".into(),
            "stop the rebase on the commit · open the file in $EDITOR".into(),
        ),
        (
            "f".into(),
            "fetch (files) · fast-forward a branch (branches)".into(),
        ),
        ("F".into(), "fetch · force checkout (branches)".into()),
        (
            "P".into(),
            "push the tag under the cursor (tags) · else the branch".into(),
        ),
        (
            "N".into(),
            "move the row to a new branch · open the worktree in a new session".into(),
        ),
        (
            "+".into(),
            "half screen: give the panes the bottom half".into(),
        ),
        (
            "W".into(),
            "split the diff into old and new columns".into(),
        ),
        (
            "{ } &".into(),
            "less / more context around a change · & shows the whole file".into(),
        ),
        (
            "w".into(),
            "commit the index without running the hooks".into(),
        ),
        (
            "S".into(),
            "stash options (files) · squash the commit and everything above it".into(),
        ),
        ("H L".into(), "scroll the diff sideways".into()),
        (
            "z Ctrl-z".into(),
            "undo / redo the last write by moving HEAD back".into(),
        ),
        (
            "Ctrl-g".into(),
            "toggle the window, from here or the session".into(),
        ),
        (
            "Esc q i".into(),
            "back to the session · no leader chords in here".into(),
        ),
    ];
    // Panel-specific rows lead, because that is what the cursor is acting on.
    rows.retain(|(key, _)| !key.is_empty());
    rows
}

/// The semantic colour for a slot before depth quantisation, falling back when
/// the preset leaves the primary slot transparent (`Reset`).
fn raw_slot_or(theme: Theme, slot: theme::Slot, fallback: theme::Slot) -> Color {
    let color = theme.color(slot);
    if color == Color::Reset {
        theme.color(fallback)
    } else {
        color
    }
}

pub(super) fn git_changes_selection(theme: Theme, focused: bool) -> Color {
    if !focused {
        return composer_selection(theme);
    }
    let depth = theme::depth();
    if depth == theme::Depth::Plain {
        return Color::Reset;
    }
    let Some(base) = theme.panel.or(theme.background) else {
        // No preset: brighten the fixed slate toward the body text.
        let tint = theme.color(theme::Slot::PromptText);
        return theme::paint_color(blend_color(COMPOSER_SELECTION, tint, 0.20), depth);
    };
    // Blend the raw palette colours, then reduce to what the terminal shows;
    // quantising first would collapse an indexed preset tint onto a grey.
    let tint = raw_slot_or(theme, theme::Slot::PromptAccent, theme::Slot::PromptText);
    theme::paint_color(blend_color(base, tint, 0.34), depth)
}

/// Paint the cursor's row with the selection background. The focused window
/// also bolds the row, so the cursor stays apart from a `v` range's wash.
pub(super) fn tint_line(line: &mut Line<'static>, theme: Theme, focused: bool) {
    let mut style = Style::default().bg(git_changes_selection(theme, focused));
    if focused {
        style = style.add_modifier(Modifier::BOLD);
    }
    for span in &mut line.spans {
        span.style = span.style.patch(style);
    }
}

/// Rows covered by a range select but not under the cursor get a dimmer wash
/// than the cursor's own row, so the cursor stays findable inside the range.
pub(super) fn range_line(line: &mut Line<'static>, theme: Theme) {
    let depth = theme::depth();
    let background = if depth == theme::Depth::Plain {
        Color::Reset
    } else {
        match theme.panel.or(theme.background) {
            Some(base) => {
                let tint = raw_slot_or(theme, theme::Slot::Accent, theme::Slot::Text);
                theme::paint_color(blend_color(base, tint, 0.10), depth)
            }
            None => theme.slot_color(theme::Slot::SelectionBg, depth),
        }
    };
    let style = Style::default().bg(background);
    for span in &mut line.spans {
        span.style = span.style.patch(style);
    }
}

fn relative_luminance((red, green, blue): (u8, u8, u8)) -> f32 {
    fn channel(value: u8) -> f32 {
        let value = f32::from(value) / 255.0;
        if value <= 0.04045 {
            value / 12.92
        } else {
            ((value + 0.055) / 1.055).powf(2.4)
        }
    }
    0.2126 * channel(red) + 0.7152 * channel(green) + 0.0722 * channel(blue)
}

fn contrast_ratio(first: f32, second: f32) -> f32 {
    let (lighter, darker) = if first > second {
        (first, second)
    } else {
        (second, first)
    };
    (lighter + 0.05) / (darker + 0.05)
}

/// Warning ink for the git window. The semantic warning slot stays amber on
/// dark pages, but on light pages that amber falls below readable contrast;
/// darken it (keeping its hue) until it reads on the page, panel and the
/// selection washes the cursor can paint over it.
pub(super) fn git_changes_warn(theme: Theme) -> Color {
    let depth = theme::depth();
    let raw = theme.color(theme::Slot::PromptWarn);
    if depth == theme::Depth::Plain {
        return Color::Reset;
    }
    let Some(page) = theme.background.or(theme.panel).and_then(theme::rgb) else {
        return theme::paint_color(raw, depth);
    };
    if relative_luminance(page) <= 0.6 {
        return theme::paint_color(raw, depth);
    }
    if depth == theme::Depth::Ansi16 {
        // A 16-colour terminal quantises amber to bright yellow, which washes
        // out on a light page; black is the dark ink every palette provides.
        return Color::Indexed(0);
    }
    let Some((red, green, blue)) = theme::rgb(raw) else {
        return theme::paint_color(raw, depth);
    };
    let mut backgrounds = Vec::new();
    let mut add_background = |color: Color| {
        for candidate in [color, theme::paint_color(color, depth)] {
            if let Some(rgb) = theme::rgb(candidate) {
                let luminance = relative_luminance(rgb);
                if !backgrounds.contains(&luminance) {
                    backgrounds.push(luminance);
                }
            }
        }
    };
    for background in [
        theme.background,
        theme.panel,
        Some(composer_selection(theme)),
        Some(git_changes_selection(theme, true)),
        Some(git_changes_selection(theme, false)),
        Some(dialog_background(theme)),
    ]
    .into_iter()
    .flatten()
    {
        add_background(background);
    }
    let mut channels = [f32::from(red), f32::from(green), f32::from(blue)];
    for _ in 0..128 {
        let rounded = [
            channels[0].round() as u8,
            channels[1].round() as u8,
            channels[2].round() as u8,
        ];
        let painted = theme::paint_color(Color::Rgb(rounded[0], rounded[1], rounded[2]), depth);
        let ink = theme::rgb(painted).map(relative_luminance).unwrap_or(0.0);
        if backgrounds
            .iter()
            .all(|background| contrast_ratio(ink, *background) >= 4.5)
        {
            return painted;
        }
        channels = channels.map(|channel| channel * 0.92);
    }
    theme::paint_color(
        Color::Rgb(
            channels[0].round() as u8,
            channels[1].round() as u8,
            channels[2].round() as u8,
        ),
        depth,
    )
}

/// One row of a flat panel that carries a single preformatted label.
pub(super) fn line_row_line(row: &LineRow, width: usize, theme: Theme) -> Line<'static> {
    let label = if row.detail.is_empty() {
        row.text.clone()
    } else {
        format!("{}  {}", row.text, row.detail)
    };
    Line::from(Span::styled(
        truncate(&label, width),
        Style::default().fg(composer_text(theme)),
    ))
}

/// A band's top border: `┌1 files · submodules ────┐`. The rule fills the rest of
/// the border, so the tab row is set into it rather than sitting on a blank row.
/// The shown panel is bold while the window has the keys; the cursor below marks
/// the selection, so the tab itself is never reversed.
pub(super) fn band_header(
    section: Section,
    shown: Panel,
    focused: bool,
    width: usize,
    theme: Theme,
) -> (Line<'static>, Vec<(u16, u16, Panel)>) {
    let mut spans = Vec::new();
    let mut tabs = Vec::new();
    let mut column = 0u16;
    spans.push(Span::styled(
        format!("{} ", section.index() + 1),
        Style::default().fg(if focused {
            composer_accent(theme)
        } else {
            composer_muted(theme)
        }),
    ));
    column += 2;
    for (index, panel) in section.panels().iter().enumerate() {
        if index > 0 {
            spans.push(Span::styled(
                glyphs::sep(),
                Style::default().fg(composer_muted(theme)),
            ));
            column += 3;
        }
        // Where this label starts and how wide it is, so a click on it can focus
        // the panel without the caller re-deriving the spacing.
        let label_width = glyphs::width(panel.label()) as u16;
        tabs.push((column, label_width, *panel));
        // The tab row names the panel; the cursor below is what has the focus.
        // Reversing the shown label made the header read as the selection.
        let style = if *panel == shown {
            let style = Style::default().fg(composer_text(theme));
            if focused {
                style.add_modifier(Modifier::BOLD)
            } else {
                style
            }
        } else {
            Style::default().fg(composer_muted(theme))
        };
        spans.push(Span::styled(panel.label(), style));
        column += label_width;
    }
    let used: usize = spans
        .iter()
        .map(|span| glyphs::width(span.content.as_ref()))
        .sum();
    if used < width {
        // A trailing space keeps the last label off the rule.
        spans.push(Span::styled(
            glyphs::repeat_to(glyphs::current().rule, width - used),
            Style::default().fg(composer_inactive_border(theme)),
        ));
    }
    (Line::from(spans), tabs)
}

/// Split the body over the five bands by `BAND_SHARES`. Rows the percentages
/// leave over go to the largest remainders; on a body too short for every band
/// to keep `BAND_MIN_HEIGHT` the taller bands lend a row rather than leave one
/// band a bare header. The result always sums back to `available`.
///
/// `stash_focused` hands the stash band a much larger share: when the user is
/// working on the stash, the other bands only need a glance, so the stash gets
/// the room to show its entries.
pub(super) fn band_heights(available: usize, stash_focused: bool) -> [usize; 5] {
    let shares = if stash_focused {
        [20, 10, 10, 20, 40]
    } else {
        BAND_SHARES
    };
    let mut heights = [0; 5];
    let mut remainder = [0; 5];
    for (index, share) in shares.iter().enumerate() {
        heights[index] = available * share / 100;
        remainder[index] = available * share % 100;
    }
    for _ in heights.iter().sum::<usize>()..available {
        let pick = (0..5).max_by_key(|index| remainder[*index]).unwrap_or(0);
        heights[pick] += 1;
        remainder[pick] = 0;
    }
    let floor = BAND_MIN_HEIGHT.min(available / 5);
    while let Some(short) = (0..5).find(|index| heights[*index] < floor) {
        let Some(donor) = (0..5)
            .filter(|index| heights[*index] >= BAND_MIN_HEIGHT)
            .max_by_key(|index| heights[*index])
        else {
            break;
        };
        heights[donor] -= 1;
        heights[short] += 1;
    }
    heights
}

/// Title, body and syntax hint for the change under a row: one file, or every
/// file below a directory. `None` for a stage header, which owns no diff of its
/// own. The pane preview and the `Enter` overlay both read from here so the two
/// can never drift apart.
pub(super) fn change_preview(
    cwd: Option<&Path>,
    row: Option<&ChangeRow>,
    changes: &[FileChange],
    diff: DiffOptions,
) -> Option<(String, String, Option<String>)> {
    let cwd = cwd?;
    match row? {
        ChangeRow::File { index, .. } => {
            let change = changes.get(*index)?;
            let title = match &change.orig_path {
                Some(orig) => format!("{} · {orig} → {}", change.code, change.path),
                None => format!("{} · {}", change.code, change.path),
            };
            // A tracked diff names its file in its own headers; an untracked
            // one is bare contents, so the path selects the syntax.
            Some((
                title,
                diff_text(cwd, change, diff),
                Some(change.path.clone()),
            ))
        }
        ChangeRow::Dir { path, files, .. } => {
            let count = if *files == 1 {
                "1 file".to_string()
            } else {
                format!("{files} files")
            };
            // One stage's diff is what a directory preview has always shown;
            // pick the half the first change under it belongs to.
            let stage = changes
                .iter()
                .find(|change| change.path == *path || change.path.starts_with(&format!("{path}/")))
                .map(|change| change.stage)
                .unwrap_or(Stage::Unstaged);
            Some((
                format!("{path}/ · {count}"),
                directory_diff_text(cwd, path, stage, changes, diff),
                None,
            ))
        }
    }
}

/// Preview of one branch: its commits against the base, or against upstream
/// when it has one. `(title, body, syntax hint)`.
pub(super) fn branch_preview(cwd: &Path, row: &BranchRow) -> (String, String, Option<String>) {
    let mut parts = Vec::new();
    let position = match (row.ahead, row.behind) {
        (0, 0) => "up to date".to_string(),
        (ahead, 0) => format!("{ahead} ahead"),
        (0, behind) => format!("{behind} behind"),
        (ahead, behind) => format!("{ahead} ahead, {behind} behind"),
    };
    let arrow = glyphs::current().arrow;
    let header = glyphs::file_header();
    match &row.upstream {
        Some(upstream) => parts.push(format!(
            "{header}{} {arrow} {upstream} ({position})",
            row.name
        )),
        None => parts.push(format!("{header}{} (no upstream)", row.name)),
    }
    // The log is what makes a branch worth looking at: show what it adds over
    // its upstream, or over the current branch when it has none.
    let range = match &row.upstream {
        Some(upstream) if row.ahead > 0 => format!("{upstream}..{}", row.name),
        _ if !row.current => format!("HEAD..{}", row.name),
        _ => row.name.clone(),
    };
    match git_capture(
        cwd,
        &[
            "log",
            "-n",
            &COMMIT_LIMIT.to_string(),
            "--format=%h %s (%an, %ar)",
            &range,
        ],
    ) {
        Some(text) if !text.trim().is_empty() => parts.push(text),
        _ => parts.push("no commits of its own".into()),
    }
    (format!("branch · {}", row.name), parts.join("\n"), None)
}

/// Preview of one commit: its stat followed by the patch.
pub(super) fn commit_preview(
    cwd: &Path,
    row: &CommitRow,
    diff: DiffOptions,
) -> (String, String, Option<String>) {
    let stat = git_capture(
        cwd,
        &[
            "show",
            "--stat",
            "--format=%H%n%an <%ae>%n%ar%n%n%s",
            &row.hash,
        ],
    )
    .unwrap_or_else(|| format!("{}\n\n{}", row.hash, row.subject));
    let unified = diff.unified_arg();
    let patch = git_capture(
        cwd,
        &[
            "show",
            "--patch",
            "--format=",
            "--no-color",
            &unified,
            &row.hash,
        ],
    )
    .unwrap_or_default();
    let text = if patch.trim().is_empty() {
        // A merge or an empty commit has no patch to show. Say so explicitly:
        // a bare header reads like a failed load.
        format!("{stat}\n\n(this commit changes no files)")
    } else {
        format!("{stat}\n{patch}")
    };
    (format!("commit · {}", row.short), text, Some("diff".into()))
}

/// Preview of one stash entry: its patch against the commit it was made on.
pub(super) fn stash_preview(
    cwd: &Path,
    row: &StashRow,
    diff: DiffOptions,
) -> (String, String, Option<String>) {
    let unified = diff.unified_arg();
    let text = git_capture(
        cwd,
        &[
            "stash",
            "show",
            "--patch",
            "--stat",
            "--include-untracked",
            &unified,
            &row.reference,
        ],
    )
    .unwrap_or_else(|| format!("could not read {}", row.reference));
    (
        format!("stash · {}", row.reference),
        text,
        Some("diff".into()),
    )
}

/// Row under the cursor of a flat panel.
pub(super) fn row_of(git_changes: &GitChanges, panel: Panel) -> Option<&LineRow> {
    git_changes
        .rows_of(panel)
        .get(git_changes.flat[panel.index()].selected)
}

pub(super) fn empty_panel_text(panel: Panel) -> &'static str {
    match panel {
        Panel::Files => "no uncommitted changes",
        Panel::Worktrees => "no linked worktrees",
        Panel::Submodules => "no submodules",
        Panel::Branches => "no local branches",
        Panel::RemoteBranches => "no remote branches",
        Panel::Tags => "no tags",
        Panel::Commits => "no commits yet",
        Panel::Reflog => "no reflog entries",
        Panel::Stash => "nothing stashed",
    }
}

/// Preview of a worktree, submodule, remote branch, tag or reflog entry.
pub(super) fn row_preview(
    cwd: &Path,
    panel: Panel,
    row: &LineRow,
) -> (String, String, Option<String>) {
    let key = row.key.as_str();
    let (title, args): (String, Vec<String>) = match panel {
        Panel::Worktrees => (
            format!("worktree · {key}"),
            vec!["worktree".into(), "list".into(), "--porcelain".into()],
        ),
        Panel::Submodules => (
            format!("submodule · {key}"),
            vec!["submodule".into(), "status".into(), "--recursive".into()],
        ),
        Panel::RemoteBranches => (
            format!("remote · {key}"),
            vec![
                "log".into(),
                "-n".into(),
                COMMIT_LIMIT.to_string(),
                "--format=%h %s (%an, %ar)".into(),
                key.into(),
            ],
        ),
        Panel::Tags => (
            format!("tag · {key}"),
            vec![
                "show".into(),
                "--stat".into(),
                "--format=%H%n%an%n%ar%n%n%s".into(),
                key.into(),
            ],
        ),
        Panel::Reflog => (
            format!("reflog · {}", row.text),
            vec![
                "show".into(),
                "--stat".into(),
                "--format=%H%n%an%n%ar%n%n%s".into(),
                key.into(),
            ],
        ),
        _ => (
            panel.label().into(),
            vec!["log".into(), "-n".into(), "1".into()],
        ),
    };
    let borrowed: Vec<&str> = args.iter().map(String::as_str).collect();
    let text = git_capture(cwd, &borrowed).unwrap_or_else(|| row.detail.clone());
    let hint = matches!(panel, Panel::Tags | Panel::Reflog).then(|| "diff".to_string());
    (title, text, hint)
}

/// One directory: indent, fold glyph, name, then how many files it holds and
/// their combined line counts.
pub(super) fn dir_line(
    path: &str,
    depth: usize,
    folded: bool,
    staged: bool,
    stats: DirStats,
    width: usize,
    theme: Theme,
) -> Line<'static> {
    let DirStats {
        files,
        added,
        removed,
    } = stats;
    let counts = if added + removed > 0 {
        format!("+{added} -{removed}")
    } else {
        String::new()
    };
    let reserve = glyphs::width(counts.as_str());
    let indent = depth * 2;
    // indent + glyph + space, then the counts and the gap before them.
    let room = width
        .saturating_sub(indent + 2 + reserve + usize::from(reserve > 0))
        .max(1);
    let name = path.rsplit('/').next().unwrap_or(path);
    // A folded directory still says how many files it hides.
    let label = if folded {
        format!("{name}/ ({files})")
    } else {
        format!("{name}/")
    };
    let mut spans = vec![
        Span::raw("  ".repeat(depth)),
        Span::styled(
            if folded {
                glyphs::pick("▸ ", "> ")
            } else {
                "▾ "
            },
            Style::default().fg(composer_muted(theme)),
        ),
        // The directory takes the colour of the half it reports, so a staged
        // tree reads the same as the files inside it.
        Span::styled(
            truncate(&label, room),
            Style::default().fg(if staged {
                composer_success(theme)
            } else {
                composer_text(theme)
            }),
        ),
    ];
    if !counts.is_empty() {
        let shown = spans
            .iter()
            .map(|span| glyphs::width(span.content.as_ref()))
            .sum::<usize>();
        let pad = width.saturating_sub(shown + reserve);
        if pad > 0 {
            spans.push(Span::raw(" ".repeat(pad)));
        }
        spans.push(Span::styled(
            format!("+{added}"),
            Style::default().fg(composer_success(theme)),
        ));
        spans.push(Span::raw(" "));
        spans.push(Span::styled(
            format!("-{removed}"),
            Style::default().fg(composer_danger(theme)),
        ));
    }
    Line::from(spans)
}

/// One branch: a marker for the checked-out branch, its name, then how far it
/// sits from its upstream.
pub(super) fn branch_line(row: &BranchRow, width: usize, theme: Theme) -> Line<'static> {
    let marker = if row.current { "* " } else { "  " };
    let track = match (row.ahead, row.behind) {
        (0, 0) => String::new(),
        (ahead, 0) => format!(" ↑{ahead}"),
        (0, behind) => format!(" ↓{behind}"),
        (ahead, behind) => format!(" ↑{ahead} ↓{behind}"),
    };
    let reserved = glyphs::width(marker) + glyphs::width(track.as_str());
    let room = width.saturating_sub(reserved).max(1);
    let mut spans = vec![
        Span::styled(
            marker,
            if row.current {
                Style::default().fg(composer_success(theme))
            } else {
                Style::default().fg(composer_muted(theme))
            },
        ),
        Span::styled(
            truncate(&row.name, room),
            Style::default().fg(composer_text(theme)),
        ),
    ];
    if !track.is_empty() {
        spans.push(Span::styled(
            track,
            Style::default().fg(git_changes_warn(theme)),
        ));
    }
    Line::from(spans)
}

/// One commit: a marker while it is the copied one, short hash, subject, then
/// the author's relative date.
pub(super) fn commit_line(
    row: &CommitRow,
    yanked: bool,
    width: usize,
    theme: Theme,
) -> Line<'static> {
    // The date is the optional tail; drop it before the subject when narrow.
    let marker = if yanked {
        glyphs::pick("● ", "+ ")
    } else {
        "  "
    };
    let date = truncate(&row.date, width / 3);
    let hash_width = glyphs::width(marker) + glyphs::width(&row.short) + 1;
    let date_width = glyphs::width(date.as_str()) + usize::from(!date.is_empty());
    let room = width.saturating_sub(hash_width + date_width).max(1);
    let mut spans = Vec::with_capacity(4);
    spans.push(if yanked {
        Span::styled(marker, Style::default().fg(git_changes_warn(theme)))
    } else {
        Span::raw(marker)
    });
    // The graph lanes frame the row, so they stay muted while the hash and
    // subject carry the colour that says pushed or unpushed.
    if !row.graph.is_empty() {
        spans.push(Span::styled(
            format!("{} ", truncate(&row.graph, 16)),
            Style::default().fg(composer_muted(theme)),
        ));
    }
    // Pushed commits are history the remote already has, so they dim; a commit
    // still waiting to be pushed keeps the bright accent. The split is per
    // commit, not per branch, so a rebased or partially pushed branch reads
    // correctly.
    let (hash_color, subject_color) = if row.pushed {
        (composer_muted(theme), composer_muted(theme))
    } else {
        (composer_accent(theme), composer_text(theme))
    };
    // The refs sit between the hash and the subject, the way lazygit marks
    // `HEAD -> main, tag: v1` on the row that carries them.
    let refs = if row.refs.is_empty() {
        String::new()
    } else {
        format!("({}) ", truncate(&row.refs, room / 2))
    };
    let refs_width = glyphs::width(refs.as_str());
    spans.extend([
        Span::styled(format!("{} ", row.short), Style::default().fg(hash_color)),
        Span::styled(refs, Style::default().fg(composer_success(theme))),
        Span::styled(
            truncate(&row.subject, room.saturating_sub(refs_width)),
            Style::default().fg(subject_color),
        ),
    ]);
    if !date.is_empty() && width > 24 {
        let shown = spans
            .iter()
            .map(|span| glyphs::width(span.content.as_ref()))
            .sum::<usize>();
        let pad = width.saturating_sub(shown + glyphs::width(date.as_str()));
        if pad > 0 {
            spans.push(Span::raw(" ".repeat(pad)));
        }
        spans.push(Span::styled(
            date,
            Style::default().fg(composer_muted(theme)),
        ));
    }
    Line::from(spans)
}

/// One stash entry: its ref, then the message git recorded with it.
pub(super) fn stash_line(row: &StashRow, width: usize, theme: Theme) -> Line<'static> {
    let reference = format!("{} ", row.reference);
    let room = width
        .saturating_sub(glyphs::width(reference.as_str()))
        .max(1);
    Line::from(vec![
        Span::styled(reference, Style::default().fg(composer_accent(theme))),
        Span::styled(
            truncate(&row.message, room),
            Style::default().fg(composer_text(theme)),
        ),
    ])
}

/// One changed file: indent, status letter, name, then the line counts.
pub(super) fn file_line(
    change: &FileChange,
    depth: usize,
    staged: bool,
    flat: bool,
    width: usize,
    theme: Theme,
) -> Line<'static> {
    let counts = if change.counted {
        format!("+{} -{}", change.added, change.removed)
    } else {
        String::new()
    };
    let reserve = glyphs::width(counts.as_str());
    // indent + letter + space, then the counts and the gap before them.
    let room = width
        .saturating_sub(depth * 2 + 2 + reserve + usize::from(reserve > 0))
        .max(1);
    let mut spans = vec![Span::raw("  ".repeat(depth))];
    spans.extend([
        // One row per path, so the colour has to come from the merged row and
        // not from whichever half happens to be the primary index: a staged
        // change is green, one still in the worktree is red.
        Span::styled(
            change.code.to_string(),
            Style::default().fg(if staged {
                composer_success(theme)
            } else {
                composer_danger(theme)
            }),
        ),
        Span::raw(" "),
        Span::styled(
            // A flat list has no directory rows, so the path has to carry the
            // whole location itself.
            truncate(
                if flat {
                    &change.path
                } else {
                    change.path.rsplit('/').next().unwrap_or(&change.path)
                },
                room,
            ),
            Style::default().fg(composer_text(theme)),
        ),
    ]);
    if change.counted {
        let shown = spans
            .iter()
            .map(|span| glyphs::width(span.content.as_ref()))
            .sum::<usize>();
        let pad = width.saturating_sub(shown + reserve);
        if pad > 0 {
            spans.push(Span::raw(" ".repeat(pad)));
        }
        spans.push(Span::styled(
            format!("+{}", change.added),
            Style::default().fg(composer_success(theme)),
        ));
        spans.push(Span::raw(" "));
        spans.push(Span::styled(
            format!("-{}", change.removed),
            Style::default().fg(composer_danger(theme)),
        ));
    }
    Line::from(spans)
}

/// Run git and return its stdout, or `None` when it fails. The output is kept
/// raw: `-z` output is NUL-separated and must not be trimmed.
/// Pair a unified diff into two columns, lazygit's `W`: removed lines on the
/// left, added lines on the right, context repeated on both sides so a rewrite
/// reads as one row instead of two distant ones. Changed cells are told apart
/// by ink only (`DiffDeleteFg` / `DiffAddFg`); no fill is painted. Words that
/// changed between similar lines are bolded in that same ink.
pub(super) fn split_diff_rows(lines: &[String], width: usize, theme: Theme) -> Vec<Line<'static>> {
    let half = width.saturating_sub(3).max(8) / 2;
    let delete_ink = composer_danger(theme);
    let add_ink = composer_success(theme);
    let delete_style = Style::default().fg(delete_ink);
    let add_style = Style::default().fg(add_ink);
    let delete_emphasis = split_emphasis_style(delete_style);
    let add_emphasis = split_emphasis_style(add_style);
    let mut rows = Vec::with_capacity(lines.len());
    let mut index = 0;
    while index < lines.len() {
        let line = &lines[index];
        let header = line.starts_with("@@")
            || line.starts_with("diff ")
            || line.starts_with("index ")
            || line.starts_with("--- ")
            || line.starts_with("+++ ")
            || line.starts_with("new file")
            || line.starts_with("deleted file")
            || line.starts_with("similarity")
            || line.starts_with("rename ");
        if header {
            rows.push(Line::from(Span::styled(
                truncate(line, width),
                Style::default().fg(composer_muted(theme)),
            )));
            index += 1;
            continue;
        }
        let mut removed = Vec::new();
        while index < lines.len()
            && lines[index].starts_with('-')
            && !lines[index].starts_with("--- ")
        {
            removed.push(lines[index].clone());
            index += 1;
        }
        let mut added = Vec::new();
        while index < lines.len()
            && lines[index].starts_with('+')
            && !lines[index].starts_with("+++ ")
        {
            added.push(lines[index].clone());
            index += 1;
        }
        if removed.is_empty() && added.is_empty() {
            // Context: the same text on both sides, so the columns stay aligned.
            let text = &lines[index];
            let pad = " ".repeat(half.saturating_sub(glyphs::width(text.as_str())));
            rows.push(Line::from(vec![
                Span::styled(
                    truncate(text, half),
                    Style::default().fg(composer_text(theme)),
                ),
                Span::raw(pad),
                Span::styled(
                    glyphs::split_sep(),
                    Style::default().fg(composer_muted(theme)),
                ),
                Span::styled(
                    truncate(text, half),
                    Style::default().fg(composer_text(theme)),
                ),
            ]));
            index += 1;
            continue;
        }
        let (removed_emphasis, added_emphasis) = split_line_emphasis(&removed, &added);
        for row in 0..removed.len().max(added.len()) {
            let left = removed.get(row).map(String::as_str).unwrap_or_default();
            let right = added.get(row).map(String::as_str).unwrap_or_default();
            let left_spans = split_cell_spans(
                left,
                removed_emphasis.get(row).map(Vec::as_slice).unwrap_or(&[]),
                half,
                delete_style,
                delete_emphasis,
            );
            let right_spans = split_cell_spans(
                right,
                added_emphasis.get(row).map(Vec::as_slice).unwrap_or(&[]),
                half,
                add_style,
                add_emphasis,
            );
            let left_width: usize = left_spans.iter().map(glyphs::span_width).sum();
            let right_width: usize = right_spans.iter().map(glyphs::span_width).sum();
            let left_pad = " ".repeat(half.saturating_sub(left_width));
            let right_pad = " ".repeat(half.saturating_sub(right_width));
            let mut spans = left_spans;
            spans.push(Span::styled(left_pad, Style::default()));
            spans.push(Span::styled(
                glyphs::split_sep(),
                Style::default().fg(composer_muted(theme)),
            ));
            spans.extend(right_spans);
            spans.push(Span::styled(right_pad, Style::default()));
            rows.push(Line::from(spans));
        }
    }
    rows
}

/// How similar two lines must be for their words to count as changed versions
/// of each other: the share of non-whitespace characters in words they share.
const MIN_LINE_SIMILARITY_PERCENT: i64 = 40;
/// Above this many deleted/added line pairs, only pairs near the same place in
/// the block are considered, so a huge rewrite cannot take quadratic time.
const MAX_LINE_PAIRS: usize = 250_000;
/// Largest token table the alignment inside one line pair fills.
const MAX_ALIGNMENT_CELLS: usize = 1_000_000;

#[derive(Clone)]
struct SplitTokenLine {
    /// Byte offset of the end of each token in the line's content.
    ends: Vec<usize>,
    /// Token IDs; equal tokens share an ID.
    ids: Vec<usize>,
    /// IDs of the non-whitespace tokens, sorted, duplicates kept.
    sorted_ids: Vec<usize>,
    /// Number of non-whitespace characters.
    length: usize,
}

fn split_content(line: &str) -> &str {
    line.strip_prefix('-')
        .or_else(|| line.strip_prefix('+'))
        .unwrap_or(line)
}

fn is_split_word_rune(ch: char) -> bool {
    ch == '_' || ch.is_alphanumeric() || matches!(ch, '\u{0300}'..='\u{036F}')
}

fn tokenize_split_line<'a>(
    text: &'a str,
    ids: &mut std::collections::HashMap<&'a str, usize>,
    lengths: &mut Vec<usize>,
) -> SplitTokenLine {
    let mut line = SplitTokenLine {
        ends: Vec::new(),
        ids: Vec::new(),
        sorted_ids: Vec::new(),
        length: 0,
    };
    let mut pos = 0;
    while pos < text.len() {
        let first = text[pos..].chars().next().expect("a char boundary");
        let end = if is_split_word_rune(first) {
            let mut end = pos + first.len_utf8();
            while end < text.len() {
                let next = text[end..].chars().next().expect("a char boundary");
                if !is_split_word_rune(next) {
                    break;
                }
                end += next.len_utf8();
            }
            end
        } else {
            pos + first.len_utf8()
        };
        let token = &text[pos..end];
        let id = match ids.get(token) {
            Some(&id) => id,
            None => {
                let id = lengths.len();
                let length = if first.is_whitespace() {
                    0
                } else {
                    token.chars().count()
                };
                lengths.push(length);
                ids.insert(token, id);
                id
            }
        };
        line.ends.push(end);
        line.ids.push(id);
        let length = lengths[id];
        if length > 0 {
            line.sorted_ids.push(id);
            line.length += length;
        }
        pos = end;
    }
    line.sorted_ids.sort_unstable();
    line
}

/// By how much sharing `common` non-whitespace characters clears the
/// similarity bar, in hundredths of a character; `None` if it does not.
fn split_excess_similarity(common: usize, a: usize, b: usize) -> Option<i64> {
    let excess = 100 * 2 * common as i64 - MIN_LINE_SIMILARITY_PERCENT * (a + b) as i64;
    (excess >= 0).then_some(excess)
}

fn split_pair_value(a: &SplitTokenLine, b: &SplitTokenLine, lengths: &[usize]) -> Option<i64> {
    split_excess_similarity(a.length.min(b.length), a.length, b.length)?;
    let mut common = 0usize;
    let (mut i, mut j) = (0, 0);
    while i < a.sorted_ids.len() && j < b.sorted_ids.len() {
        match a.sorted_ids[i].cmp(&b.sorted_ids[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                common += lengths[a.sorted_ids[i]];
                i += 1;
                j += 1;
            }
        }
    }
    let value = split_excess_similarity(common, a.length, b.length)?;
    Some(value + 1)
}

/// Pair deleted and added lines of a block that are changed versions of each
/// other. Pairs do not cross: of all order-preserving pairings, the one whose
/// paired lines share the most words wins. Returns the added index for each
/// deleted line, or `None`.
fn pair_split_lines(
    deleted: &[SplitTokenLine],
    added: &[SplitTokenLine],
    lengths: &[usize],
) -> Vec<Option<usize>> {
    let mut pairs = vec![None; deleted.len()];
    if deleted.is_empty() || added.is_empty() {
        return pairs;
    }
    // Row bounds keep a huge rewrite near-linear.
    let reach = if deleted.len().saturating_mul(added.len()) > MAX_LINE_PAIRS {
        MAX_LINE_PAIRS / deleted.len() / 2
    } else {
        added.len()
    };
    let row_bounds = |i: usize| -> (usize, usize) {
        let center = i.saturating_mul(added.len()) / deleted.len();
        (
            center.saturating_sub(reach),
            center.saturating_add(reach).min(added.len()),
        )
    };
    const SKIP_DELETED: u8 = 0;
    const SKIP_ADDED: u8 = 1;
    const PAIR: u8 = 2;
    let mut steps: Vec<Vec<u8>> = vec![Vec::new(); deleted.len() + 1];
    let mut previous = vec![0i64; added.len() + 1];
    let mut current = vec![0i64; added.len() + 1];
    for i in 1..=deleted.len() {
        let (low, high) = row_bounds(i);
        let (previous_low, previous_high) = row_bounds(i - 1);
        let row = &mut steps[i];
        row.resize(high - low + 1, SKIP_DELETED);
        for j in low..=high {
            let mut best = -1i64;
            let mut best_step = SKIP_DELETED;
            if j >= previous_low && j <= previous_high {
                best = previous[j];
            }
            if j > low && current[j - 1] > best {
                best = current[j - 1];
                best_step = SKIP_ADDED;
            }
            if j > previous_low && j - 1 <= previous_high {
                if let Some(value) = split_pair_value(&deleted[i - 1], &added[j - 1], lengths) {
                    let candidate = previous[j - 1] + value;
                    if candidate > best {
                        best = candidate;
                        best_step = PAIR;
                    }
                }
            }
            current[j] = best;
            row[j - low] = best_step;
        }
        std::mem::swap(&mut previous, &mut current);
    }
    let mut j = added.len();
    let mut i = deleted.len();
    while i > 0 {
        let (low, high) = row_bounds(i);
        if j < low || j > high {
            pairs[i - 1] = None;
            i -= 1;
            continue;
        }
        match steps[i][j - low] {
            SKIP_DELETED => {
                i -= 1;
                pairs[i] = None;
            }
            SKIP_ADDED => j = j.saturating_sub(1),
            PAIR => {
                i -= 1;
                j = j.saturating_sub(1);
                pairs[i] = Some(j);
            }
            _ => {
                i -= 1;
                pairs[i] = None;
            }
        }
    }
    pairs
}

#[derive(Clone, Copy)]
struct SplitAlignedRun {
    equal: bool,
    a_start: usize,
    a_end: usize,
    b_start: usize,
    b_end: usize,
}

fn push_split_run(runs: &mut Vec<SplitAlignedRun>, equal: bool, a_len: usize, b_len: usize) {
    if a_len == 0 && b_len == 0 {
        return;
    }
    if runs.last().is_none_or(|run| run.equal != equal) {
        let (a_start, b_start) = runs
            .last()
            .map(|run| (run.a_end, run.b_end))
            .unwrap_or((0, 0));
        runs.push(SplitAlignedRun {
            equal,
            a_start,
            a_end: a_start,
            b_start,
            b_end: b_start,
        });
    }
    let last = runs.last_mut().expect("just pushed a run");
    last.a_end += a_len;
    last.b_end += b_len;
}

/// Align two token sequences, preferring fewer changed items and fewer changed
/// runs so a word inserted in the middle of a line does not split the rest.
fn align_split_tokens(a: &[usize], b: &[usize]) -> Vec<SplitAlignedRun> {
    const KEEP: u8 = 0;
    const REMOVE: u8 = 1;
    const ADD: u8 = 2;
    const COST_OF_CHANGE: i64 = 2;
    const COST_OF_RUN: i64 = 1;
    let cost_of_next = |cost: i64, last: u8| -> i64 {
        cost + if last == KEEP {
            COST_OF_CHANGE + COST_OF_RUN
        } else {
            COST_OF_CHANGE
        }
    };
    let mut prefix = 0;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix < a.len() - prefix
        && suffix < b.len() - prefix
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }
    let mut runs = Vec::new();
    push_split_run(&mut runs, true, prefix, prefix);
    let middle_a = &a[prefix..a.len() - suffix];
    let middle_b = &b[prefix..b.len() - suffix];
    if middle_a.is_empty()
        || middle_b.is_empty()
        || middle_a.len() * middle_b.len() > MAX_ALIGNMENT_CELLS
    {
        push_split_run(&mut runs, false, middle_a.len(), middle_b.len());
    } else {
        let columns = middle_b.len() + 1;
        let mut steps = vec![KEEP; (middle_a.len() + 1) * columns];
        let mut previous = vec![0i64; columns];
        let mut current = vec![0i64; columns];
        for j in 1..columns {
            steps[j] = ADD;
            previous[j] = cost_of_next(previous[j - 1], steps[j - 1]);
        }
        for i in 1..=middle_a.len() {
            let row = i * columns;
            let above = (i - 1) * columns;
            steps[row] = REMOVE;
            current[0] = cost_of_next(previous[0], steps[above]);
            for j in 1..columns {
                let mut cost = cost_of_next(current[j - 1], steps[row + j - 1]);
                let mut step = ADD;
                let remove = cost_of_next(previous[j], steps[above + j]);
                if remove < cost {
                    cost = remove;
                    step = REMOVE;
                }
                if middle_a[i - 1] == middle_b[j - 1] && previous[j - 1] < cost {
                    cost = previous[j - 1];
                    step = KEEP;
                }
                current[j] = cost;
                steps[row + j] = step;
            }
            std::mem::swap(&mut previous, &mut current);
        }
        let mut path = Vec::with_capacity(middle_a.len() + middle_b.len());
        let mut i = middle_a.len();
        let mut j = middle_b.len();
        while i > 0 || j > 0 {
            let step = steps[i * columns + j];
            path.push(step);
            if step != ADD {
                i -= 1;
            }
            if step != REMOVE {
                j -= 1;
            }
        }
        for &step in path.iter().rev() {
            match step {
                KEEP => push_split_run(&mut runs, true, 1, 1),
                REMOVE => push_split_run(&mut runs, false, 1, 0),
                ADD => push_split_run(&mut runs, false, 0, 1),
                _ => {}
            }
        }
    }
    push_split_run(&mut runs, true, suffix, suffix);
    runs
}

fn split_span_of_tokens(
    line: &SplitTokenLine,
    start: usize,
    end: usize,
) -> Option<std::ops::Range<usize>> {
    if start == end || start >= end || end > line.ends.len() {
        return None;
    }
    let start_byte = if start == 0 { 0 } else { line.ends[start - 1] };
    let end_byte = line.ends[end - 1];
    (start_byte < end_byte).then_some(start_byte..end_byte)
}

fn push_split_span(spans: &mut Vec<std::ops::Range<usize>>, span: std::ops::Range<usize>) {
    if span.start == span.end {
        return;
    }
    if let Some(last) = spans.last_mut() {
        if last.end == span.start {
            last.end = span.end;
            return;
        }
    }
    spans.push(span);
}

fn changed_split_spans(
    a: &SplitTokenLine,
    b: &SplitTokenLine,
    lengths: &[usize],
) -> (Vec<std::ops::Range<usize>>, Vec<std::ops::Range<usize>>) {
    let runs = align_split_tokens(&a.ids, &b.ids);
    let mut common = 0usize;
    for run in &runs {
        if run.equal {
            for &id in &a.ids[run.a_start..run.a_end] {
                common += lengths[id];
            }
        }
    }
    if split_excess_similarity(common, a.length, b.length).is_none() {
        return (Vec::new(), Vec::new());
    }
    let mut in_a = Vec::new();
    let mut in_b = Vec::new();
    for (i, run) in runs.iter().enumerate() {
        let has_word = a.ids[run.a_start..run.a_end]
            .iter()
            .any(|&id| lengths[id] > 0);
        let changed = !run.equal
            || (i > 0
                && i + 1 < runs.len()
                && runs[i - 1].a_start < runs[i - 1].a_end
                && runs[i - 1].b_start < runs[i - 1].b_end
                && !has_word);
        if changed {
            if let Some(span) = split_span_of_tokens(a, run.a_start, run.a_end) {
                push_split_span(&mut in_a, span);
            }
            if let Some(span) = split_span_of_tokens(b, run.b_start, run.b_end) {
                push_split_span(&mut in_b, span);
            }
        }
    }
    (in_a, in_b)
}

/// Changed byte spans of the paired deleted and added lines of one block.
type LineEmphasis = (
    Vec<Vec<std::ops::Range<usize>>>,
    Vec<Vec<std::ops::Range<usize>>>,
);

/// Changed byte spans of the paired deleted and added lines of one block.
fn split_line_emphasis(deleted: &[String], added: &[String]) -> LineEmphasis {
    let mut in_deleted = vec![Vec::new(); deleted.len()];
    let mut in_added = vec![Vec::new(); added.len()];
    if deleted.is_empty() || added.is_empty() {
        return (in_deleted, in_added);
    }
    let mut ids: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let mut lengths = Vec::new();
    let deleted_lines: Vec<SplitTokenLine> = deleted
        .iter()
        .map(|line| tokenize_split_line(split_content(line), &mut ids, &mut lengths))
        .collect();
    let added_lines: Vec<SplitTokenLine> = added
        .iter()
        .map(|line| tokenize_split_line(split_content(line), &mut ids, &mut lengths))
        .collect();
    for (i, paired) in pair_split_lines(&deleted_lines, &added_lines, &lengths)
        .into_iter()
        .enumerate()
    {
        if let Some(j) = paired {
            let (left, right) = changed_split_spans(&deleted_lines[i], &added_lines[j], &lengths);
            in_deleted[i] = left;
            in_added[j] = right;
        }
    }
    (in_deleted, in_added)
}

fn split_emphasis_style(base: Style) -> Style {
    if theme::depth() == theme::Depth::Plain {
        base
    } else {
        base.add_modifier(Modifier::BOLD)
    }
}

/// One side of a split row, truncated to `width` cells. `emphasis` holds byte
/// ranges within the line's content after the leading `-`/`+`; those cells get
/// `emphasized` instead of `base`, with no background of their own.
fn split_cell_spans(
    line: &str,
    emphasis: &[std::ops::Range<usize>],
    width: usize,
    base: Style,
    emphasized: Style,
) -> Vec<Span<'static>> {
    let prefix = usize::from(line.starts_with('-') || line.starts_with('+'));
    let total = glyphs::width(line);
    let ellipsis = glyphs::current().ellipsis;
    let ellipsis_width = glyphs::width(ellipsis);
    if total > width && width <= ellipsis_width {
        return vec![Span::styled(glyphs::take(ellipsis, width), base)];
    }
    let (limit, append_ellipsis) = if total > width {
        (width - ellipsis_width, true)
    } else {
        (width, false)
    };
    let mut segments: Vec<(String, bool)> = Vec::new();
    let mut used = 0usize;
    let mut range_index = 0usize;
    for (byte, ch) in line.char_indices() {
        let cells = glyphs::char_width(ch);
        if used + cells > limit {
            break;
        }
        let changed = if byte >= prefix {
            let relative = byte - prefix;
            while range_index < emphasis.len() && relative >= emphasis[range_index].end {
                range_index += 1;
            }
            range_index < emphasis.len()
                && relative >= emphasis[range_index].start
                && relative < emphasis[range_index].end
        } else {
            false
        };
        match segments.last_mut() {
            Some((text, flag)) if *flag == changed => text.push(ch),
            _ => segments.push((ch.to_string(), changed)),
        }
        used += cells;
    }
    if append_ellipsis {
        match segments.last_mut() {
            Some((text, false)) => text.push_str(ellipsis),
            _ => segments.push((ellipsis.to_string(), false)),
        }
    }
    if segments.is_empty() {
        return vec![Span::styled(String::new(), base)];
    }
    segments
        .into_iter()
        .map(|(text, changed)| {
            let style = if changed { emphasized } else { base };
            Span::styled(text, style)
        })
        .collect()
}

/// Drop the first `skip` display columns of a line, keeping each span's style,
/// so `H`/`L` can reveal the right half of a diff too wide for the pane.
pub(super) fn shift_left(line: Line<'static>, skip: usize) -> Line<'static> {
    if skip == 0 {
        return line;
    }
    let base = line.style;
    let mut left = skip;
    let mut spans = Vec::new();
    for span in line.spans {
        let width = glyphs::width(span.content.as_ref());
        if left >= width {
            left -= width;
            continue;
        }
        let mut kept = String::new();
        for character in span.content.chars() {
            let cell = glyphs::width(character.to_string().as_str());
            if left > 0 {
                // A wide character the edge cuts through goes whole.
                left = left.saturating_sub(cell);
                continue;
            }
            kept.push(character);
        }
        spans.push(Span::styled(kept, span.style));
    }
    Line::from(spans).style(base)
}
