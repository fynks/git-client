#![forbid(unsafe_code)]

mod git;

use rune::tok::{self, type_};
use rune::{AppSpec, Cx, El, Tx, col, el, row, text, text_input, TextEdit};
use std::path::{Path, PathBuf};

#[derive(Default)]
struct State {
    repo: Option<PathBuf>,
    branch: String,
    files: Vec<git::File>,
    selected: Option<usize>,
    diff: String,
    message: TextEdit,
    notice: String,
}

fn refresh(s: &mut State) {
    if let Some(repo) = &s.repo {
        match git::status(repo) {
            Ok((branch, files)) => {
                s.branch = branch;
                s.files = files;
                s.selected = s.selected.filter(|i| *i < s.files.len());
                s.notice = "Working tree refreshed".into();
            }
            Err(error) => s.notice = error,
        }
    }
}

fn button(label: &'static str, action: fn(&mut State, &mut Tx), primary: bool) -> El {
    let theme = tok::theme(true);
    el()
        .key(label)
        .role("button")
        .label(label)
        .focusable(true)
        .padding(9.0)
        .radius(7.0)
        .fill(if primary { tok::accent(0, true) } else { theme.card })
        .child(text(label).font(type_::LABEL).color(theme.text))
        .on_press(action)
}

fn select_file(s: &mut State, index: usize) {
    s.selected = Some(index);
    if let (Some(repo), Some(file)) = (&s.repo, s.files.get(index)) {
        s.diff = git::diff(repo, file).unwrap_or_else(|error| error);
    }
}

fn stage_file(s: &mut State, index: usize) {
    if let (Some(repo), Some(file)) = (&s.repo, s.files.get(index)) {
        let result = if file.staged {
            git::unstage(repo, file)
        } else {
            git::stage(repo, file)
        };
        s.notice = result.err().unwrap_or_else(|| {
            if file.staged { "File unstaged" } else { "File staged" }.into()
        });
        refresh(s);
    }
}

fn file_entry(s: &State, index: usize) -> El {
    let theme = tok::theme(true);
    let file = &s.files[index];
    let path = Path::new(&file.path);
    let name = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let parent = path.parent().map(|p| p.to_string_lossy().into_owned()).unwrap_or_default();
    let selected = s.selected == Some(index);
    let kind_color = match file.kind.as_str() {
        "added" => tok::accent(1, true),
        "deleted" => tok::accent(2, true),
        _ => theme.text_secondary,
    };
    let file_row = row()
        .key(format!("file-row-{index}"))
        .w_full()
        .gap(8.0)
        .padding(8.0)
        .radius(6.0)
        .fill(if selected { theme.card } else { theme.bg })
        .on_press(move |state: &mut State| select_file(state, index))
        .child(text(&file.kind[..1].to_uppercase()).color(kind_color))
        .child(
            col()
                .w_full()
                .gap(2.0)
                .child(text(name).font(type_::LABEL).color(theme.text))
                .child(text(parent).font(type_::MONO_CAPTION).color(theme.text_secondary)),
        )
        .child(
            el()
                .key(format!("stage-{index}"))
                .role("button")
                .label(if file.staged { "Unstage file" } else { "Stage file" })
                .focusable(true)
                .padding(6.0)
                .radius(5.0)
                .fill(theme.bg)
                .child(text(if file.staged { "−" } else { "+" }).color(theme.text))
                .on_press(move |state: &mut State, _tx: &mut Tx| stage_file(state, index)),
        );
    file_row.into()
}

fn file_section(s: &State, staged: bool) -> El {
    let theme = tok::theme(true);
    let count = s.files.iter().filter(|f| f.staged == staged).count();
    let title = if staged { "STAGED CHANGES" } else { "CHANGES" };
    let mut section = col()
        .w_full()
        .gap(5.0)
        .child(
            row()
                .w_full()
                .padding(8.0)
                .child(text(title).font(type_::SECTION).color(theme.text_secondary))
                .child(el().w_full())
                .child(text(count.to_string()).font(type_::LABEL).color(theme.text_secondary)),
        );
    for (i, file) in s.files.iter().enumerate() {
        if file.staged == staged {
            section = section.child(file_entry(s, i));
        }
    }
    if count == 0 {
        section = section.child(text(if staged { "Nothing staged yet" } else { "Working tree clean" }).color(theme.text_secondary));
    }
    section.into()
}

fn diff_view(s: &State) -> El {
    let theme = tok::theme(true);
    let title = s.selected.and_then(|i| s.files.get(i)).map(|f| f.path.as_str()).unwrap_or("Select a file to review");
    let mut lines = col().w_full().gap(1.0);
    if s.diff.is_empty() {
        lines = lines.child(text("Choose a changed file to see its unified diff.").color(theme.text_secondary));
    } else {
        for (n, line) in s.diff.lines().take(1200).enumerate() {
            let color = if line.starts_with('+') && !line.starts_with("+++") {
                tok::accent(1, true)
            } else if line.starts_with('-') && !line.starts_with("---") {
                tok::accent(2, true)
            } else {
                theme.text_secondary
            };
            lines = lines.child(
                row()
                    .key(format!("diff-line-{n}"))
                    .w_full()
                    .padding(2.0)
                    .fill(theme.bg)
                    .child(text(line.to_owned()).font(type_::MONO_CAPTION).color(color)),
            );
        }
        if s.diff.lines().count() > 1200 {
            lines = lines.child(text("Diff clipped after 1,200 lines.").color(theme.text_secondary));
        }
    }
    col()
        .w_full()
        .h_full()
        .gap(10.0)
        .padding(16.0)
        .fill(theme.bg)
        .child(text(title).font(type_::TITLE).color(theme.text))
        .child(lines)
}

fn view(s: &State, _cx: &mut Cx<State>) -> El {
    let theme = tok::theme(true);
    let mut toolbar = row()
        .w_full()
        .h(58.0)
        .gap(12.0)
        .padding(12.0)
        .fill(theme.card)
        .child(text("◈  Rune Git").font(type_::TITLE).color(theme.text));
    if let Some(repo) = &s.repo {
        let name = repo.file_name().unwrap_or_default().to_string_lossy();
        toolbar = toolbar
            .child(text(name.as_ref()).font(type_::TITLE).color(theme.text))
            .child(text(format!("⎇  {}", s.branch)).font(type_::LABEL).color(theme.text_secondary));
    }
    toolbar = toolbar
        .child(el().w_full())
        .child(button("Refresh", refresh_action, false))
        .child(button("Open repository", open, false));

    let main = if s.repo.is_none() {
        col()
            .w_full()
            .h_full()
            .center()
            .gap(12.0)
            .fill(theme.bg)
            .child(text("Your work, in view.").font(type_::TITLE).color(theme.text))
            .child(text("Open a Git repository to review and stage changes.").color(theme.text_secondary))
            .child(button("Open repository", open, true))
            .into()
    } else {
        row()
            .w_full()
            .h_full()
            .child(
                col()
                    .w(350.0)
                    .h_full()
                    .gap(12.0)
                    .padding(12.0)
                    .fill(theme.bg)
                    .child(file_section(s, false))
                    .child(file_section(s, true)),
            )
            .child(diff_view(s))
            .into()
    };

    let footer = if s.repo.is_some() {
        let staged = s.files.iter().filter(|f| f.staged).count();
        let input = text_input(&s.message, type_::BODY)
            .key("commit-message")
            .label("Commit message")
            .placeholder("Describe the change", theme.text_secondary)
            .on_edit(|state: &mut State| &mut state.message);
        row()
            .w_full()
            .gap(10.0)
            .padding(12.0)
            .fill(theme.card)
            .child(input)
            .child(text(format!("{staged} staged")).font(type_::LABEL).color(theme.text_secondary))
            .child(button("Commit", commit, true))
            .child(button("Pull", pull, false))
            .child(button("Push", push, false))
            .child(text(&s.notice).font(type_::LABEL).color(theme.text_secondary))
    } else {
        row()
    };
    col()
        .w_full()
        .h_full()
        .fill(theme.bg)
        .child(toolbar)
        .child(main)
        .child(footer)
}

fn open(_s: &mut State, tx: &mut Tx) {
    let options = rune::FileDialogOptions { title: "Open Git repository".into(), ..Default::default() };
    tx.open_folder(options, |s: &mut State, answer, _tx| match answer {
        Ok(Some(path)) => match git::status(&path) {
            Ok((branch, files)) => {
                s.repo = Some(path);
                s.branch = branch;
                s.files = files;
                s.selected = None;
                s.diff.clear();
                s.notice = "Repository opened".into();
            }
            Err(error) => s.notice = error,
        },
        Ok(None) => {}
        Err(error) => s.notice = format!("Folder selection failed: {error}"),
    });
}

fn refresh_action(s: &mut State, _tx: &mut Tx) { refresh(s); }
fn commit(s: &mut State, _tx: &mut Tx) {
    if let Some(repo) = &s.repo {
        s.notice = git::commit(repo, &s.message.text).unwrap_or_else(|error| error);
        if s.notice == "Commit created" { s.message = TextEdit::default(); }
        refresh(s);
    }
}
fn pull(s: &mut State, _tx: &mut Tx) {
    if let Some(repo) = &s.repo { s.notice = git::pull(repo).unwrap_or_else(|error| error); refresh(s); }
}
fn push(s: &mut State, _tx: &mut Tx) {
    if let Some(repo) = &s.repo { s.notice = git::push(repo).unwrap_or_else(|error| error); refresh(s); }
}

fn main() {
    rune::run(AppSpec::new("Rune Git", (1120.0, 740.0), State::default, view));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn app_builds_a_native_headless_runtime() {
        let _runtime = rune::Runtime::new(State::default(), view, (1120.0, 740.0), rune::Env { system_dark: true, scale: 1.0 });
    }
}
