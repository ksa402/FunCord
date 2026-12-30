pub mod apps;
pub mod audio;
pub mod capture;
pub mod decode;
pub mod encode;
pub mod gpu;
pub mod host;
pub mod log;
pub mod net;
pub mod pace;
pub mod party;
pub mod people;
pub mod present;
pub mod relay;
pub mod secure;
pub mod settings;
pub mod signal;
pub mod vault;
pub mod sources;
pub mod viewer;
pub mod wifi;

/// Everything the user interface needs to hear about, as (event, json).
pub type Ui = std::sync::Arc<dyn Fn(&str, serde_json::Value) + Send + Sync>;

/// The server a build comes with, for whoever hands the program to friends: FUNCORD_SERVER while building.
/// The public build has none, and asks for one.
pub const BUILT_IN: Option<&str> = option_env!("FUNCORD_SERVER");

pub(crate) fn short_name(value: &serde_json::Value) -> String {
    let name: String = value.as_str().unwrap_or("").trim().chars().filter(|c| !c.is_control()).take(32).collect();
    if name.is_empty() { "بدون اسم".into() } else { name }
}
