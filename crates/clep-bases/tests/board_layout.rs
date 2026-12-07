use std::path::Path;

use clep_bases::base::{BaseDiagnosticSeverity, parse_base};

const BASE: &str = r#"
name = "Reading"
[properties]
stage = { type = "select", options = ["Next", "Done"] }
workflow = { type = "status", options = [{ value = "Done", group = "complete" }] }
notes = { type = "text" }
kind = { type = "text" }
"#;

#[test]
fn boards_require_a_select_status_or_scalar_system_group() {
    for (group, valid) in [
        (Some("stage"), true),
        (Some("prop.stage"), true),
        (Some("workflow"), true),
        (Some("kind"), true),
        (Some("sys.project"), true),
        (Some("prop.kind"), false),
        (Some("notes"), false),
        (Some("missing"), false),
        (Some("tags"), false),
        (Some("sys.aliases"), false),
        (Some("body"), false),
        (None, false),
    ] {
        let mut raw = format!("{BASE}\n[[views]]\nname = 'Shelf'\nlayout = 'board'\n");
        if let Some(field) = group {
            raw.push_str(&format!("group_by = '{field}'\n"));
        }
        let (_, diagnostics) = parse_base(Path::new("bases/reading.base.toml"), &raw);
        let errors: Vec<_> = diagnostics
            .iter()
            .filter(|d| matches!(d.severity, BaseDiagnosticSeverity::Error))
            .collect();
        if valid {
            assert!(errors.is_empty(), "{group:?}: {errors:?}");
        } else {
            assert!(
                errors
                    .iter()
                    .any(|d| d.path.as_deref() == Some("views[0].group_by")),
                "{group:?}: {errors:?}"
            );
        }
    }
}

#[test]
fn future_layout_loads_alongside_table_and_round_trips_its_name() {
    let raw =
        format!("{BASE}\n[[views]]\nname = 'Map'\nlayout = 'atlas'\n[[views]]\nname = 'List'\n");
    let (base, diagnostics) = parse_base(Path::new("bases/reading.base.toml"), &raw);
    assert!(
        diagnostics
            .iter()
            .all(|d| !matches!(d.severity, BaseDiagnosticSeverity::Error)),
        "{diagnostics:?}"
    );
    let views = serde_json::to_value(base.unwrap().file.views).unwrap();
    assert_eq!(views[0]["layout"], "atlas");
    assert_eq!(views[1]["layout"], "table");
}
