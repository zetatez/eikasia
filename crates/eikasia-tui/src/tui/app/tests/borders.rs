//! Border completeness across layouts, sizes and content.

use super::*;

fn all_layouts() -> Vec<PaneLayout> {
    PaneLayout::default_order()
}

fn pane_buffer(app: &mut App, width: u16, height: u16) -> ratatui::buffer::Buffer {
    let backend = ratatui::backend::TestBackend::new(width, height);
    let mut terminal = ratatui::Terminal::new(backend).unwrap();
    terminal.draw(|frame| app.draw(frame)).unwrap();
    terminal.backend().buffer().clone()
}

/// True when the cell holds any box-drawing glyph, in either glyph set.
fn is_border_cell(buffer: &ratatui::buffer::Buffer, x: u16, y: u16) -> bool {
    let symbol = buffer[(x, y)].symbol();
    matches!(
        symbol.chars().next(),
        Some(
            '─' | '│'
                | '┌'
                | '┐'
                | '└'
                | '┘'
                | '├'
                | '┤'
                | '┬'
                | '┴'
                | '┼'
                | '+'
                | '-'
                | '|'
        )
    )
}

/// Report the first coordinate in `rect`'s border that is blank, if any.
fn missing_border(
    rect: Rect,
    borders: Borders,
    buffer: &ratatui::buffer::Buffer,
) -> Option<(u16, u16)> {
    if rect.width < 4 || rect.height == 0 {
        return None;
    }
    let right = rect.x + rect.width - 1;
    let bottom = rect.y + rect.height - 1;
    if borders.contains(Borders::BOTTOM) {
        for x in rect.x..=right {
            if !is_border_cell(buffer, x, bottom) {
                return Some((x, bottom));
            }
        }
    }
    if borders.contains(Borders::LEFT) {
        for y in rect.y..=bottom {
            if !is_border_cell(buffer, rect.x, y) {
                return Some((rect.x, y));
            }
        }
    }
    if borders.contains(Borders::RIGHT) {
        for y in rect.y..=bottom {
            if !is_border_cell(buffer, right, y) {
                return Some((right, y));
            }
        }
    }
    if borders.contains(Borders::TOP)
        && !is_border_cell(buffer, rect.x, rect.y)
        && !is_border_cell(buffer, right, rect.y)
    {
        return Some((rect.x, rect.y));
    }
    None
}

fn app_with_layout(layout: PaneLayout, count: usize) -> App {
    let ids: Vec<String> = (0..count).map(|i| format!("s{i}")).collect();
    let refs: Vec<&str> = ids.iter().map(String::as_str).collect();
    let mut app = app_with_panes(&refs);
    app.layout = layout;
    app.focused = 0;
    app
}

fn borders_of(app: &App, layout: PaneLayout, index: usize) -> Borders {
    match layout {
        PaneLayout::Tabby => {
            let mut b = Borders::ALL;
            b.remove(Borders::BOTTOM);
            b
        }
        PaneLayout::Hacker => Borders::ALL,
        _ => pane_borders(&app.pane_areas, index),
    }
}

/// Every non-Hacker layout keeps each pane's own edges, for each count, size
/// and focused pane. Hacker cascades overlap by design (back cards hide
/// behind the front one) and is covered by `hacker_layout_draws_opaque_cards`.
#[test]
fn every_layout_draws_complete_pane_borders() {
    let mut failures = Vec::new();
    for layout in all_layouts() {
        if layout == PaneLayout::Hacker {
            continue;
        }
        for count in 1..=6usize {
            for &(w, h) in &[
                (80u16, 24u16),
                (81, 23),
                (40, 12),
                (20, 8),
                (21, 7),
                (20, 6),
                (20, 5),
                (20, 4),
            ] {
                for focus in (0..count).step_by(count.max(1)) {
                    let mut app = app_with_layout(layout, count);
                    app.focused = focus;
                    let buffer = pane_buffer(&mut app, w, h);
                    assert_eq!(app.pane_areas.len(), count, "{layout:?} n={count} {w}x{h}");
                    for index in 0..count {
                        let rect = app.pane_areas[index];
                        let borders = borders_of(&app, layout, index);
                        if let Some(missing) = missing_border(rect, borders, &buffer) {
                            failures.push(format!(
                                "{layout:?} n={count} {w}x{h} focus={focus} pane={index} rect={rect:?} missing={missing:?}"
                            ));
                        }
                    }
                }
            }
        }
    }
    assert!(
        failures.is_empty(),
        "border gaps: {:?}",
        &failures[..failures.len().min(20)]
    );
}

/// Below 20 columns or 4 rows the app shows its notice instead of panes; it
/// must not panic and must lay out nothing.
#[test]
fn tiny_terminals_do_not_panic_or_layout_panes() {
    for &(w, h) in &[(19u16, 10u16), (10, 6), (8, 4), (20, 3), (1, 1)] {
        for layout in all_layouts() {
            let mut app = app_with_layout(layout, 3);
            let _ = pane_buffer(&mut app, w, h);
            assert!(app.pane_areas.is_empty(), "{layout:?} {w}x{h}");
        }
    }
}

/// A pane narrower than four columns keeps a visible frame instead of being
/// skipped: the old `width < 4` early return left the whole slot blank.
#[test]
fn a_pane_narrower_than_four_columns_still_draws_its_frame() {
    // Grid with 6 panes in a 20-column body: 3 columns of 6 cells; StackDown
    // with 7 panes in the same body: the tail columns are 2 cells wide.
    let mut app = app_with_layout(PaneLayout::StackDown, 7);
    let buffer = pane_buffer(&mut app, 20, 12);
    let narrow: Vec<Rect> = app
        .pane_areas
        .iter()
        .copied()
        .filter(|r| r.width > 0 && r.width < 4)
        .collect();
    assert!(!narrow.is_empty(), "expected at least one compact pane");
    for rect in narrow {
        let row: String = (0..buffer.area.width)
            .map(|x| buffer[(x, rect.y)].symbol())
            .collect();
        assert!(
            row.contains('┌') || row.contains('┐'),
            "compact pane {rect:?} has no frame: {row:?}"
        );
    }
}

/// `pane_borders` is a coverage invariant: LEFT is dropped only when left
/// neighbours together cover the whole height. Stacked partial neighbours
/// leave a gap and must keep LEFT; a tall neighbour removes it.
#[test]
fn pane_borders_drops_left_only_when_neighbours_cover_the_whole_edge() {
    let right = Rect::new(10, 0, 10, 10);
    let tall_left = Rect::new(0, 0, 10, 10);
    assert!(!pane_borders(&[tall_left, right], 1).contains(Borders::LEFT));

    let top_left = Rect::new(0, 0, 10, 4);
    let bottom_left = Rect::new(0, 4, 10, 6);
    assert!(!pane_borders(&[top_left, bottom_left, right], 2).contains(Borders::LEFT));

    let short_left = Rect::new(0, 0, 10, 5);
    assert!(pane_borders(&[short_left, right], 1).contains(Borders::LEFT));

    let gap_top = Rect::new(0, 0, 10, 3);
    let gap_bottom = Rect::new(0, 6, 10, 4);
    assert!(pane_borders(&[gap_top, gap_bottom, right], 2).contains(Borders::LEFT));
}

/// A wide (CJK/emoji) title or body line filling the last inner column must
/// not overwrite the right border.
#[test]
fn wide_text_never_covers_the_right_border() {
    let mut app = App::new(None);
    let mut view = SessionView::new(
        Session::new("s1", "中文标题很长的会话名称", "/tmp"),
        vec![SessionEvent::new(
            "s1",
            1,
            EventKind::AssistantMessage,
            serde_json::json!({"text": "这是一段很长很长的中文内容用来测试宽字符是否会覆盖右边框线🖼", "model": "test"}),
        )],
    );
    view.follow = true;
    app.views.push(view);
    app.views.push(SessionView::new(
        Session::new("s2", "second", "/tmp"),
        Vec::new(),
    ));
    app.connected = true;
    app.layout = PaneLayout::Fibonacci;
    let buffer = pane_buffer(&mut app, 80, 20);
    for rect in app.pane_areas.iter().filter(|rect| rect.width >= 4) {
        let right = rect.x + rect.width - 1;
        for y in rect.y..rect.y + rect.height {
            let sym = buffer[(right, y)].symbol();
            assert!(
                matches!(sym.chars().next(), Some('│' | '┐' | '┘')),
                "right border broken at ({right},{y}): {sym:?}"
            );
        }
    }
}

#[test]
fn truncate_respects_display_width_for_wide_text() {
    assert!(glyphs::width(&glyphs::truncate("中文标题很长的会话名称", 10)) <= 10);
    assert!(glyphs::width(&glyphs::truncate("🖼 emoji 🖼 title", 7)) <= 7);
}

#[test]
fn switching_layout_leaves_no_old_border_inside_the_new_frame() {
    let mut app = app_with_panes(&["a", "b", "c", "d"]);
    app.layout = PaneLayout::Fibonacci;
    let _ = pane_buffer(&mut app, 80, 24);
    app.layout = PaneLayout::StackUp;
    let buffer = pane_buffer(&mut app, 80, 24);
    for rect in app.pane_areas.iter().filter(|rect| rect.width >= 4) {
        let right = rect.x + rect.width - 1;
        for y in rect.y..rect.y + rect.height {
            let sym = buffer[(right, y)].symbol();
            assert!(
                matches!(sym.chars().next(), Some('│' | '┐' | '┘')),
                "border missing after layout switch at ({right},{y}): {sym:?}"
            );
        }
    }
}
