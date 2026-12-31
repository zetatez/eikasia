use super::*;

fn press(app: &mut App, code: KeyCode, tx: &UnboundedSender<Command>) {
    app.handle_git_changes_key(KeyEvent::new(code, KeyModifiers::NONE), tx);
}

fn type_filter(app: &mut App, text: &str, tx: &UnboundedSender<Command>) {
    press(app, KeyCode::Char('/'), tx);
    for character in text.chars() {
        press(app, KeyCode::Char(character), tx);
    }
    press(app, KeyCode::Enter, tx);
}

#[test]
fn filter_belongs_to_the_focused_panel() {
    let mut app = app_with(vec![
        change("src/a.rs", Stage::Staged, 'A'),
        change("docs/b.md", Stage::Unstaged, 'M'),
    ]);
    app.git_changes.branch_rows = vec![
        BranchRow {
            name: "main".into(),
            current: true,
            ..BranchRow::default()
        },
        BranchRow {
            name: "feature/login".into(),
            ..BranchRow::default()
        },
        BranchRow {
            name: "hotfix".into(),
            ..BranchRow::default()
        },
    ];
    app.focus_git_changes();
    let tx = tx();

    type_filter(&mut app, "b.md", &tx);
    assert_eq!(app.git_changes.query(Panel::Files), "b.md");
    assert_eq!(app.git_changes.entries.len(), 2, "docs/, b.md");

    app.select_panel(Panel::Branches);
    type_filter(&mut app, "login", &tx);
    assert_eq!(app.git_changes.query(Panel::Branches), "login");
    assert_eq!(app.git_changes.query(Panel::Files), "b.md");
    assert_eq!(app.git_changes.len(Panel::Branches), 1);
    assert_eq!(
        app.git_changes.branch_at(0).map(|row| row.name.as_str()),
        Some("feature/login")
    );
    assert_eq!(
        app.git_changes.len(Panel::Files),
        2,
        "filtering branches leaves the files tree alone"
    );

    // The filtered branch list drives row actions and mouse-free navigation.
    app.move_panel(1);
    assert_eq!(
        app.git_changes.cursor(Panel::Branches).selected,
        0,
        "the cursor clamps to the filtered list"
    );
    app.delete_selected_branch();
    assert_eq!(
        app.git_changes
            .confirm
            .as_ref()
            .map(|confirm| confirm.args.clone()),
        Some(vec![
            "branch".to_string(),
            "-d".to_string(),
            "feature/login".to_string()
        ])
    );
    app.git_changes.confirm = None;

    // Esc while typing clears only this panel's query.
    press(&mut app, KeyCode::Char('/'), &tx);
    for character in "hotfix".chars() {
        press(&mut app, KeyCode::Char(character), &tx);
    }
    assert_eq!(app.git_changes.len(Panel::Branches), 1);
    press(&mut app, KeyCode::Esc, &tx);
    assert!(!app.git_changes.filtering);
    assert_eq!(app.git_changes.query(Panel::Branches), "");
    assert_eq!(app.git_changes.query(Panel::Files), "b.md");
    assert_eq!(app.git_changes.len(Panel::Branches), 3);
}

#[test]
fn filtered_typed_lists_retarget_their_actions() {
    let mut app = app_with(Vec::new());
    app.git_changes.commit_rows = vec![
        CommitRow {
            hash: "1111111".into(),
            short: "1111111".into(),
            subject: "add tests".into(),
            ..CommitRow::default()
        },
        CommitRow {
            hash: "2222222".into(),
            short: "2222222".into(),
            subject: "fix build".into(),
            ..CommitRow::default()
        },
    ];
    app.git_changes.tag_rows = vec![
        LineRow {
            key: "v1.0".into(),
            text: "v1.0".into(),
            ..LineRow::default()
        },
        LineRow {
            key: "release-2".into(),
            text: "release-2".into(),
            ..LineRow::default()
        },
    ];
    app.git_changes.stash_rows = vec![
        StashRow {
            reference: "stash@{0}".into(),
            message: "first wip".into(),
        },
        StashRow {
            reference: "stash@{1}".into(),
            message: "second fix".into(),
        },
    ];
    app.focus_git_changes();
    let tx = tx();

    app.select_panel(Panel::Commits);
    type_filter(&mut app, "fix", &tx);
    assert_eq!(app.git_changes.len(Panel::Commits), 1);
    assert_eq!(
        app.selected_commit().map(|row| row.hash),
        Some("2222222".to_string())
    );
    app.copy_selected_commit();
    assert_eq!(
        app.git_changes
            .cherry_pick
            .as_ref()
            .map(|row| row.hash.as_str()),
        Some("2222222")
    );
    assert!(app.enter_commit_view());
    assert_eq!(
        app.git_changes
            .commit_view
            .as_ref()
            .map(|view| view.hash.as_str()),
        Some("2222222")
    );
    app.git_changes.commit_view = None;

    app.select_panel(Panel::Tags);
    type_filter(&mut app, "rel", &tx);
    assert_eq!(app.git_changes.len(Panel::Tags), 1);
    app.delete_selected_tag();
    assert_eq!(
        app.git_changes
            .confirm
            .as_ref()
            .map(|confirm| confirm.args.clone()),
        Some(vec![
            "tag".to_string(),
            "-d".to_string(),
            "release-2".to_string()
        ])
    );
    app.git_changes.confirm = None;

    app.select_panel(Panel::Stash);
    type_filter(&mut app, "second", &tx);
    assert_eq!(app.git_changes.len(Panel::Stash), 1);
    assert_eq!(
        app.git_changes
            .stash_at(0)
            .map(|row| row.reference.as_str()),
        Some("stash@{1}")
    );
    app.drop_selected_stash();
    assert_eq!(
        app.git_changes
            .confirm
            .as_ref()
            .map(|confirm| confirm.args.clone()),
        Some(vec![
            "stash".to_string(),
            "drop".to_string(),
            "stash@{1}".to_string()
        ])
    );
}

#[test]
fn filtered_panel_draws_only_matching_rows() {
    let mut app = app_with(Vec::new());
    app.git_changes.branch_rows = vec![
        BranchRow {
            name: "feature/login".into(),
            ..BranchRow::default()
        },
        BranchRow {
            name: "zebra".into(),
            ..BranchRow::default()
        },
    ];
    app.git_changes.enabled = true;
    app.git_changes.fullscreen = true;
    app.focus_git_changes();
    app.select_panel(Panel::Branches);
    let tx = tx();
    type_filter(&mut app, "login", &tx);

    let backend = ratatui::backend::TestBackend::new(80, 24);
    let mut terminal = ratatui::Terminal::new(backend).unwrap();
    terminal.draw(|frame| app.draw(frame)).unwrap();
    let screen = screen_of(&terminal);
    assert!(
        screen.contains("feature/login"),
        "the matching branch is drawn: {screen}"
    );
    assert!(
        !screen.contains("zebra"),
        "the filtered branch is hidden: {screen}"
    );
}
