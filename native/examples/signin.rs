//! Signs in the way the program does, without a window: signin.exe ws://server. Prints the address a browser would open. (test/people.test.cjs)
use serde_json::{Value, json};
use funcord_core::people;
use std::sync::Arc;
#[tokio::main]
async fn main() {
    let server = std::env::args().nth(1).expect("server");
    println!("ready {:?}", people::ready(&server).await);
    let new = match people::sign_in(&server, "en", |a| println!("open {a}")).await {
        Ok(v) => v,
        Err(e) => return println!("error {e}"),
    };
    println!("session {}", json!({ "you": new["you"], "picture": new["picture"] }));
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
    let me = people::People::start(&server, new["token"].as_str().unwrap(), "", Arc::new(move |e, v| if e == "people" { let _ = tx.send(v); }), |m| if m.is_null() { println!("ended") });
    let _ = rx.recv().await;
    println!("handle {}", me.asker().ask(json!({ "t": "me", "handle": "from_app" })).await.unwrap_or_default()["ok"]);
    println!("asked {}", me.asker().ask(json!({ "t": "ask", "handle": "khalid" })).await.unwrap_or_default()["ok"]);
    while let Some(v) = rx.recv().await {
        if v["list"].as_array().is_some_and(|l| l.iter().any(|p| p["state"] == "friend" && p["online"] == true)) {
            return println!("friend {v}");
        }
    }
}
