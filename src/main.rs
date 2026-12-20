#![forbid(unsafe_code)]
mod git;
use rune::{AppSpec,Cx,El,col,row,el,text,text_input,TextEdit};
use rune::tok::{self,type_};
#[derive(Default)] struct State { repo:Option<std::path::PathBuf>, branch:String, files:Vec<git::File>, selected:Option<usize>, diff:String, message:TextEdit, notice:String }
fn refresh(s:&mut State){ if let Some(p)=&s.repo { match git::status(p){Ok((b,f))=>{s.branch=b;s.files=f;s.notice="Repository refreshed".into()},Err(e)=>s.notice=e} } }
fn view(s:&State,_cx:&mut Cx<State>)->El { let t=tok::theme(true); let button=|label:&'static str, action:fn(&mut State,&mut rune::Tx)| el().key(label).role("button").label(label).focusable(true).padding(9.0).radius(6.0).fill(t.card).child(text(label).color(t.text)).on_press(action);
 let top=row().w_full().h(52.0).gap(12.0).padding(12.0).fill(t.card).child(text("◈  Rune Git").font(type_::TITLE).color(t.text));
 let mut top=top; if let Some(p)=&s.repo {top=top.child(text(p.file_name().unwrap_or_default().to_string_lossy().as_ref()).color(t.text)).child(text(&s.branch).color(t.text_secondary));}
 let top=top.child(el().w_full()).child(button("Open repository",open));
 let body=if s.repo.is_none(){ col().w_full().h_full().center().gap(14.0).fill(t.bg).child(text("A calmer way to work with Git").font(type_::TITLE).color(t.text)).child(text("Open a repository to review, stage, and commit changes.").color(t.text_secondary)).child(button("Open repository",open)).into() } else {
 let mut listing=col().w(330.0).h_full().gap(5.0).padding(14.0).fill(t.bg).child(text("CHANGES").color(t.text_secondary));
 for (i,f) in s.files.iter().enumerate(){ let mark=if f.staged{"●"}else{"○"}; let label=format!("{}  {}  {}",mark,f.kind,f.path); listing=listing.child(el().key(format!("file-{i}")).padding(8.0).radius(5.0).fill(if s.selected==Some(i){t.card}else{t.bg}).on_press(move |s:&mut State|{s.selected=Some(i);s.diff=git::diff(s.repo.as_ref().unwrap(),&s.files[i]).unwrap_or_else(|e|e);}).child(text(label).color(t.text))); }
 let diff=col().w_full().h_full().padding(18.0).gap(8.0).fill(t.bg).child(text(s.files.get(s.selected.unwrap_or(usize::MAX)).map(|f|f.path.as_str()).unwrap_or("Select a file to inspect its diff")).font(type_::TITLE).color(t.text)).child(text(if s.diff.is_empty(){"Diff preview appears here"}else{&s.diff}).color(t.text));
 row().w_full().h_full().child(listing).child(diff).into() };
 let footer=if s.repo.is_some(){let input=text_input(&s.message,type_::BODY).key("commit-message").label("Commit message").placeholder("Commit message",t.text_secondary).on_edit(|s:&mut State| &mut s.message); row().w_full().padding(12.0).gap(10.0).fill(t.card).child(input).child(button("Stage / unstage",stage)).child(button("Commit",commit)).child(button("Pull",pull)).child(button("Push",push)).child(text(&s.notice).color(t.text_secondary))}else{row()};
 col().w_full().h_full().fill(t.bg).child(top).child(body).child(footer)
}
fn open(s:&mut State,tx:&mut rune::Tx){let opts=rune::FileDialogOptions{title:"Open Git repository".into(),..Default::default()};tx.open_folder(opts,|s:&mut State,answer,_tx|{match answer{Ok(Some(p))=>match git::status(&p){Ok((b,f))=>{s.repo=Some(p);s.branch=b;s.files=f;s.notice="Repository opened".into()},Err(e)=>s.notice=e},Ok(None)=>{},Err(e)=>s.notice=format!("Folder selection failed: {e}")}});}
fn stage(s:&mut State,_:&mut rune::Tx){if let (Some(p),Some(i))=(&s.repo,s.selected){if let Some(f)=s.files.get(i){let result=if f.staged{git::unstage(p,f)}else{git::stage(p,f)};s.notice=result.err().unwrap_or_else(||"Index updated".into());refresh(s)}}}
fn commit(s:&mut State,_:&mut rune::Tx){if let Some(p)=&s.repo{s.notice=git::commit(p,&s.message.text).unwrap_or_else(|e|e);refresh(s)}}
fn pull(s:&mut State,_:&mut rune::Tx){if let Some(p)=&s.repo{s.notice=git::pull(p).unwrap_or_else(|e|e);refresh(s)}}
fn push(s:&mut State,_:&mut rune::Tx){if let Some(p)=&s.repo{s.notice=git::push(p).unwrap_or_else(|e|e);refresh(s)}}
fn main(){rune::run(AppSpec::new("Rune Git",(1120.0,740.0),State::default,view));}
#[cfg(test)] mod tests { #[test] fn rune_app_has_a_native_headless_runtime(){let _=rune::Runtime::new(super::State::default(),super::view,(1120.0,740.0),rune::Env{system_dark:true,scale:1.0});} }
