//! The `/stats` sidebar: charts beside the panes, never in the way.
//!
//! Unlike the read-only overlays in [`super::overlay`], this surface is not
//! modal. It takes the right fifth of the frame, intercepts no keys, and tracks
//! the focused pane. The plots built from the transcript are rebuilt from
//! `events_rev`, so a running turn redraws them as it goes; the token ledger
//! comes from the daemon and is repolled on a slow timer.

use super::*;

impl App {
    /// Whether `/stats` is on screen. The sidebar owns no keys: panes keep
    /// focus, the prompt keeps typing, and `Esc` stays with whatever else
    /// claims it.
    pub(super) fn stats_sidebar_open(&self) -> bool {
        self.stats_sidebar.is_some()
    }

    /// `/stats` toggles the sidebar instead of opening a modal overlay.
    pub(super) fn toggle_stats(&mut self, tx: &UnboundedSender<Command>) {
        if self.stats_sidebar.take().is_some() {
            self.status = "stats: closed".into();
            return;
        }
        let Some(session_id) = self.focused_session_id() else {
            self.status = "stats: no session".into();
            return;
        };
        self.stats_sidebar = Some(StatsSidebar::new(session_id));
        self.status = "stats: reading ledger…".into();
        self.poll_stats(tx);
    }

    /// Keep the sidebar pointed at the focused pane and its latest transcript.
    pub(super) fn sync_stats(&mut self, tx: &UnboundedSender<Command>) {
        if self.stats_sidebar.is_none() {
            return;
        }
        let focused = self.focused;
        let Some(view) = self.views.get(focused) else {
            self.stats_sidebar = None;
            return;
        };
        let session_id = view.session.id.clone();
        let rev = view.events_rev;
        if let Some(sidebar) = self.stats_sidebar.as_mut() {
            // Switching panes switches the numbers: a different session means
            // a different ledger, so drop the old one rather than showing
            // another pane's tokens under this pane's title.
            if sidebar.session_id != session_id {
                *sidebar = StatsSidebar::new(session_id);
            }
            if sidebar.rev != rev {
                sidebar.rev = rev;
                if let Some(info) = sidebar.info.as_ref() {
                    sidebar.data = insights::collect(info, &view.events);
                }
            }
        }
        self.poll_stats(tx);
    }

    /// Fill the charts from a ledger reply. A reply for a pane the user already
    /// left is dropped: moving the focus back would undo their switch.
    pub(super) fn update_stats(
        &mut self,
        session_id: &str,
        info: eikasia_core::ContextLedgerResult,
    ) {
        if self.stats_sidebar.is_none() {
            return;
        }
        let focused = self.focused;
        let Some(view) = self.views.get(focused) else {
            return;
        };
        let Some(sidebar) = self.stats_sidebar.as_mut() else {
            return;
        };
        if sidebar.session_id != session_id {
            return;
        }
        // An idle poll usually returns the same ledger. Rebuilding the charts
        // walks every event, so only do it when the transcript or the numbers
        // actually changed.
        let changed = sidebar.rev != view.events_rev || sidebar.info.as_ref() != Some(&info);
        if changed {
            sidebar.data = insights::collect(&info, &view.events);
        }
        sidebar.rev = view.events_rev;
        sidebar.info = Some(info);
    }

    /// Ask the daemon for the ledger, at most once per `STATS_REFRESH`.
    fn poll_stats(&mut self, tx: &UnboundedSender<Command>) {
        let Some(sidebar) = self.stats_sidebar.as_mut() else {
            return;
        };
        let due = sidebar
            .requested
            .is_none_or(|at| at.elapsed() >= STATS_REFRESH);
        if !due {
            return;
        }
        sidebar.requested = Some(Instant::now());
        let _ = tx.send(Command::Stats {
            session_id: sidebar.session_id.clone(),
        });
        // Keep the MCP block on the same slow gate as the ledger: toggles in
        // the picker land here on the next refresh without a per-frame RPC.
        let _ = tx.send(Command::ListMcp);
    }

    pub(super) fn draw_stats_sidebar(&mut self, frame: &mut Frame, rect: Rect) {
        let Some(sidebar) = self.stats_sidebar.as_ref() else {
            return;
        };
        let theme = self.theme;
        let dialog_bg = dialog_background(theme);
        let accent = composer_accent(theme);
        let muted = composer_muted(theme);
        let block = Block::default()
            .borders(Borders::ALL)
            .border_style(Style::default().fg(accent).bg(dialog_bg))
            .style(Style::default().bg(dialog_bg))
            .title(Span::styled(
                format!(" stats · {} ", short_id(&sidebar.session_id)),
                Style::default().fg(accent).bg(dialog_bg),
            ))
            .title_bottom(Span::styled(
                " /stats to hide ",
                Style::default().fg(muted).bg(dialog_bg),
            ));
        let inner = block.inner(rect);
        clear_overlay(frame, rect);
        frame.render_widget(block, rect);
        let body: Vec<Line> = if sidebar.info.is_some() {
            insights::report(&sidebar.data, theme, inner.width as usize)
        } else {
            vec![Line::from(Span::styled(
                "reading ledger…",
                Style::default().fg(muted),
            ))]
        };
        // Reserve only the rows the report leaves free: tall stats win and the
        // MCP block is hidden rather than pushing an existing metric away.
        let spare = (inner.height as usize).saturating_sub(body.len());
        frame.render_widget(
            Paragraph::new(body).style(Style::default().fg(composer_text(theme)).bg(dialog_bg)),
            inner,
        );
        if spare > 0 {
            let lines = mcp_sidebar_lines(
                &self.mcp_servers,
                &self.mcp_connecting,
                inner.width as usize,
                spare,
                theme,
            );
            if !lines.is_empty() {
                let height = lines.len() as u16;
                let area = Rect {
                    x: inner.x,
                    y: inner.y + inner.height.saturating_sub(height),
                    width: inner.width,
                    height,
                };
                frame.render_widget(
                    Paragraph::new(lines)
                        .style(Style::default().fg(composer_text(theme)).bg(dialog_bg)),
                    area,
                );
            }
        }
        repaint_overlay(frame, rect);
    }
}

/// Compact label/dotted-leader/value row matching the stats report. Every
/// string is cell-width truncated, so a long or wide-glyph name cannot panic.
fn sidebar_table_row(
    label: &str,
    label_style: Style,
    value: String,
    value_style: Style,
    leader_style: Style,
    width: usize,
) -> Line<'static> {
    let width = width.max(1);
    let value_budget = (width / 2).clamp(1, 12).min(width);
    let value = truncate(&value, value_budget);
    let value_width = glyphs::width(value.as_str());
    let label = truncate(label, width.saturating_sub(value_width + 3).max(1));
    let label_width = glyphs::width(label.as_str());
    let gap = width.saturating_sub(label_width + value_width);
    let mut spans = vec![Span::styled(label, label_style)];
    if gap >= 3 {
        spans.push(Span::raw(" "));
        spans.push(Span::styled(
            glyphs::repeat_to(glyphs::current().leader, gap - 2),
            leader_style,
        ));
        spans.push(Span::raw(" "));
    } else {
        spans.push(Span::raw(" ".repeat(gap)));
    }
    spans.push(Span::styled(value, value_style));
    truncate_line(Line::from(spans), width)
}

/// Rows for the MCP block at the bottom of the stats sidebar. `enabled` is the
/// open/closed state; connection and errors are annotations on an open server.
fn mcp_sidebar_lines(
    servers: &[eikasia_core::McpServerInfo],
    connecting: &HashSet<String>,
    width: usize,
    limit: usize,
    theme: Theme,
) -> Vec<Line<'static>> {
    if limit == 0 {
        return Vec::new();
    }
    let muted = Style::default().fg(composer_muted(theme));
    let text = Style::default().fg(composer_text(theme));
    let ok = Style::default().fg(composer_success(theme));
    let warn = Style::default().fg(composer_warn(theme));
    let danger = Style::default().fg(composer_danger(theme));
    let rule = Style::default()
        .fg(composer_muted(theme))
        .add_modifier(Modifier::DIM);

    if servers.is_empty() {
        return vec![sidebar_table_row(
            "mcp",
            muted,
            "none".into(),
            muted,
            rule,
            width,
        )];
    }

    let enabled = servers.iter().filter(|server| server.enabled).count();
    let total = servers.len();
    let mut lines = Vec::with_capacity(limit.min(total + 1));
    lines.push(sidebar_table_row(
        "mcp",
        muted,
        format!("{enabled}/{total} on"),
        muted,
        rule,
        width,
    ));
    let slots = limit.saturating_sub(1);
    if slots == 0 {
        return lines;
    }
    // Leave one row for the overflow counter, except when there is room for
    // only a single server: naming one real server beats naming the overflow.
    let keep = if total <= slots {
        total
    } else {
        slots.saturating_sub(1).max(1)
    };
    for server in servers.iter().take(keep) {
        let (status, status_style) = if !server.enabled {
            ("off".to_string(), muted)
        } else if server.error.is_some() {
            ("on · error".to_string(), danger)
        } else if connecting.contains(&server.name) {
            ("on · connect".to_string(), warn)
        } else {
            let noun = if server.tools == 1 { "tool" } else { "tools" };
            (format!("on · {} {noun}", server.tools), ok)
        };
        let label_style = if server.enabled { text } else { muted };
        lines.push(sidebar_table_row(
            &server.name,
            label_style,
            status,
            status_style,
            rule,
            width,
        ));
    }
    if total > keep && slots > 1 {
        let remaining = total - keep;
        lines.push(truncate_line(
            Line::from(Span::styled(
                format!("… +{remaining} more"),
                Style::default().fg(composer_muted(theme)),
            )),
            width,
        ));
    }
    lines.truncate(limit);
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stats_app() -> App {
        let mut app = App::new(None);
        app.views.push(SessionView::new(
            Session::new("s1", "one", "/tmp"),
            Vec::new(),
        ));
        app.focused = 0;
        app.stats_sidebar = Some(StatsSidebar::new("s1".into()));
        app
    }

    fn mcp(name: &str, enabled: bool) -> eikasia_core::McpServerInfo {
        eikasia_core::McpServerInfo {
            name: name.into(),
            enabled,
            command: "test".into(),
            tools: 3,
            resources: 0,
            prompts: 0,
            error: None,
        }
    }

    fn drain(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Command>) -> Vec<Command> {
        let mut commands = Vec::new();
        while let Ok(command) = rx.try_recv() {
            commands.push(command);
        }
        commands
    }

    fn render_stats(app: &mut App, width: u16, height: u16) -> String {
        let backend = ratatui::backend::TestBackend::new(width, height);
        let mut terminal = ratatui::Terminal::new(backend).unwrap();
        terminal
            .draw(|frame| {
                app.draw_stats_sidebar(frame, Rect::new(0, 0, width, height));
            })
            .unwrap();
        let buffer = terminal.backend().buffer();
        let mut out = String::new();
        for y in 0..height {
            for x in 0..width {
                out.push_str(buffer[(x, y)].symbol());
            }
            out.push('\n');
        }
        out
    }

    fn row_containing<'a>(text: &'a str, needle: &str) -> &'a str {
        text.lines()
            .find(|line| line.contains(needle))
            .unwrap_or_else(|| panic!("missing row containing {needle:?} in:\n{text}"))
    }

    #[test]
    fn mcp_block_distinguishes_enabled_and_disabled_servers() {
        let mut app = stats_app();
        app.mcp_servers = vec![
            mcp("files", true),
            mcp("search", false),
            mcp("github", true),
        ];
        app.mcp_connecting.insert("github".into());
        let text = render_stats(&mut app, 60, 20);
        assert!(row_containing(&text, "files").contains("on"));
        assert!(row_containing(&text, "files").contains("3 tools"));
        assert!(row_containing(&text, "search").contains("off"));
        assert!(row_containing(&text, "github").contains("connect"));
        assert!(row_containing(&text, "mcp").contains("2/3 on"));

        app.mcp_servers[0].error = Some("boom".into());
        let text = render_stats(&mut app, 60, 20);
        let files = row_containing(&text, "files");
        assert!(files.contains("on"));
        assert!(files.contains("error"));
    }

    #[test]
    fn opening_and_refreshing_stats_requests_mcp_list_without_waiting_on_the_clock() {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
        let mut app = stats_app();
        app.stats_sidebar = None;
        app.toggle_stats(&tx);
        let commands = drain(&mut rx);
        assert!(commands
            .iter()
            .any(|command| matches!(command, Command::Stats { .. })));
        assert!(commands
            .iter()
            .any(|command| matches!(command, Command::ListMcp)));

        // Make the refresh gate due explicitly instead of sleeping, then run
        // the same sync path a tick uses.
        app.stats_sidebar.as_mut().unwrap().requested = None;
        app.sync_stats(&tx);
        assert!(drain(&mut rx)
            .iter()
            .any(|command| matches!(command, Command::ListMcp)));
    }

    #[test]
    fn mcp_block_handles_empty_lists_long_names_and_tiny_heights() {
        let mut app = stats_app();
        let empty = render_stats(&mut app, 40, 20);
        assert!(row_containing(&empty, "mcp").contains("none"));

        let long = "服务器-mcp-very-long-server-name".repeat(20);
        app.mcp_servers = vec![mcp(&long, true), mcp("short", false)];
        for (width, height) in [(1, 1), (4, 2), (8, 3), (12, 4), (24, 6), (60, 1)] {
            let _ = render_stats(&mut app, width, height);
        }
    }

    #[test]
    fn mcp_block_yields_to_tall_stats_content() {
        let mut app = stats_app();
        app.stats_sidebar.as_mut().unwrap().info =
            Some(eikasia_core::ContextLedgerResult::default());
        app.stats_sidebar.as_mut().unwrap().data = insights::Data {
            total_tokens: 500,
            budget_tokens: 1_000,
            sectors: vec![insights::SectorUsage {
                name: "system".into(),
                tokens: 300,
            }],
            steps: (0..8)
                .map(|index| insights::StepUsage {
                    prompt: 100 + index,
                    cached: index,
                    total: 120,
                })
                .collect(),
            tools: vec![insights::ToolTiming {
                label: "exec_command".into(),
                ms: 40,
            }],
            ..Default::default()
        };
        app.mcp_servers = vec![mcp("files", true), mcp("search", false)];

        // Too short for the report plus the MCP block: the stats rows stay.
        let text = render_stats(&mut app, 60, 4);
        assert!(text.contains("ctx"), "{text}");

        // With spare rows the MCP block appears at the foot, without dropping
        // the report's first metric.
        let text = render_stats(&mut app, 60, 32);
        assert!(text.contains("ctx"), "{text}");
        assert!(row_containing(&text, "mcp").contains("1/2 on"));
        assert!(row_containing(&text, "files").contains("on"));
        assert!(row_containing(&text, "search").contains("off"));
    }
}
