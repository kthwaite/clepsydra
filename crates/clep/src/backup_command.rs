//! Human-readable and JSON renderers for `clep backup` reports.

use std::fmt::Display;
use std::io::{self, Write};

use clep_api::backup::BackupReport;
use clep_config::VESSEL_ACCENT as ACCENT;
use owo_colors::OwoColorize;

/// Renders an aligned, indented backup summary.
///
/// Emits ANSI styling via `owo-colors`; callers should wrap real streams in an
/// [`anstream::AutoStream`] so colour is stripped automatically under
/// `NO_COLOR` or non-TTY pipes.
pub fn render_summary(report: &BackupReport, w: &mut impl Write) -> io::Result<()> {
    let size_display = format_bytes(report.archive_bytes);
    let size_styled = size_display
        .truecolor(ACCENT.0, ACCENT.1, ACCENT.2)
        .bold()
        .to_string();
    if report.archive_bytes < 1024 {
        write_row(w, "size:", size_styled)?;
    } else {
        let exact = format!("({} bytes)", format_u64(report.archive_bytes));
        write_row(w, "size:", format!("{size_styled} {}", exact.dimmed()))?;
    }

    if report.pages == 0 {
        write_row(w, "pages:", "0")?;
    } else {
        let bytes = format!("({})", format_bytes(report.pages_bytes));
        write_row(
            w,
            "pages:",
            format!("{} {}", format_u64(report.pages), bytes.dimmed()),
        )?;
    }

    if report.attachments == 0 {
        write_row(w, "attachments:", "0")?;
    } else {
        let bytes = format!("({})", format_bytes(report.attachments_bytes));
        write_row(
            w,
            "attachments:",
            format!("{} {}", format_u64(report.attachments), bytes.dimmed()),
        )?;
    }

    let blob_noun = if report.cas_blobs == 1 {
        "blob"
    } else {
        "blobs"
    };
    if report.cas_blobs == 0 {
        write_row(w, "cas:", "0 blobs")?;
    } else {
        let bytes = format!("({})", format_bytes(report.cas_bytes));
        write_row(
            w,
            "cas:",
            format!(
                "{} {blob_noun} {}",
                format_u64(report.cas_blobs),
                bytes.dimmed()
            ),
        )?;
    }

    if report.bases > 0 {
        write_row(w, "bases:", format_u64(report.bases))?;
    }

    if report.rubbish_items > 0 {
        let item_noun = if report.rubbish_items == 1 {
            "item"
        } else {
            "items"
        };
        write_row(
            w,
            "rubbish:",
            format!("{} {item_noun}", format_u64(report.rubbish_items)),
        )?;
    }

    match report.feeds_bytes {
        Some(bytes) => write_row(w, "feeds:", format_bytes(bytes))?,
        None => write_row(w, "feeds:", "none".dimmed())?,
    }

    write_row(
        w,
        "files:",
        format!("{} total", format_u64(report.total_files)),
    )?;
    write_row(w, "duration:", format_duration_ms(report.duration_ms))?;

    Ok(())
}

/// Renders the backup report as pretty-printed, unstyled JSON.
pub fn render_json(report: &BackupReport, w: &mut impl Write) -> io::Result<()> {
    serde_json::to_writer_pretty(&mut *w, report).map_err(io::Error::other)?;
    writeln!(w)
}

fn write_row(w: &mut impl Write, label: &str, value: impl Display) -> io::Result<()> {
    let padded = format!("{label:<12}");
    writeln!(w, "  {} {value}", padded.dimmed())
}

fn format_bytes(bytes: u64) -> String {
    const UNITS: [&str; 5] = ["B", "KiB", "MiB", "GiB", "TiB"];
    if bytes < 1024 {
        return format!("{bytes} B");
    }

    let mut value = bytes as f64;
    let mut unit_idx = 0;
    while value >= 1024.0 && unit_idx + 1 < UNITS.len() {
        value /= 1024.0;
        unit_idx += 1;
    }

    let mut rounded = round_size(value);
    if rounded >= 1024.0 && unit_idx + 1 < UNITS.len() {
        value /= 1024.0;
        unit_idx += 1;
        rounded = round_size(value);
    }

    if rounded >= 100.0 {
        format!("{rounded:.0} {}", UNITS[unit_idx])
    } else {
        format!("{rounded:.1} {}", UNITS[unit_idx])
    }
}

fn round_size(value: f64) -> f64 {
    if value >= 100.0 {
        value.round()
    } else {
        (value * 10.0).round() / 10.0
    }
}

fn format_duration_ms(ms: u64) -> String {
    if ms < 1_000 {
        return format!("{ms}ms");
    }
    let tenths = ms.saturating_add(50) / 100;
    if tenths < 600 {
        return format!("{}.{}s", tenths / 10, tenths % 10);
    }
    let total_secs = ms.saturating_add(500) / 1_000;
    let hours = total_secs / 3_600;
    let mins = (total_secs % 3_600) / 60;
    let secs = total_secs % 60;
    if hours > 0 {
        format!("{hours}h {mins}m {secs}s")
    } else {
        format!("{mins}m {secs}s")
    }
}

fn format_u64(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (idx, ch) in digits.chars().enumerate() {
        if idx > 0 && (digits.len() - idx).is_multiple_of(3) {
            out.push(',');
        }
        out.push(ch);
    }
    out
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    fn sample_report() -> BackupReport {
        BackupReport {
            path: PathBuf::from("/tmp/backups/clepsydra-backup-20261217T182259Z.tar"),
            created_at: "2026-12-17T18:22:59Z".to_string(),
            archive_bytes: 14_889_779,
            duration_ms: 1_240,
            pages: 412,
            pages_bytes: 2_516_582,
            attachments: 38,
            attachments_bytes: 1_782_579,
            cas_blobs: 124,
            cas_bytes: 10_276_044,
            bases: 4,
            rubbish_items: 2,
            feeds_included: true,
            feeds_bytes: Some(430_080),
            total_files: 612,
        }
    }

    fn render_plain(report: &BackupReport) -> String {
        let mut buf = Vec::new();
        let mut stream = anstream::AutoStream::new(&mut buf, anstream::ColorChoice::Never);
        render_summary(report, &mut stream).unwrap();
        String::from_utf8(buf).unwrap()
    }

    #[test]
    fn formats_bytes_in_iec_units() {
        assert_eq!(format_bytes(0), "0 B");
        assert_eq!(format_bytes(512), "512 B");
        assert_eq!(format_bytes(1023), "1023 B");
        assert_eq!(format_bytes(1024), "1.0 KiB");
        assert_eq!(format_bytes(1536), "1.5 KiB");
        assert_eq!(format_bytes(430_080), "420 KiB");
        assert_eq!(format_bytes(1024 * 1024 - 1), "1.0 MiB");
        assert_eq!(format_bytes(14_889_779), "14.2 MiB");
        assert_eq!(format_bytes(2 * 1024 * 1024 * 1024), "2.0 GiB");
    }

    #[test]
    fn formats_durations_cleanly() {
        assert_eq!(format_duration_ms(0), "0ms");
        assert_eq!(format_duration_ms(42), "42ms");
        assert_eq!(format_duration_ms(999), "999ms");
        assert_eq!(format_duration_ms(1_000), "1.0s");
        assert_eq!(format_duration_ms(1_240), "1.2s");
        assert_eq!(format_duration_ms(59_949), "59.9s");
        assert_eq!(format_duration_ms(59_950), "1m 0s");
        assert_eq!(format_duration_ms(125_000), "2m 5s");
    }

    #[test]
    fn renders_aligned_plain_summary_with_all_populated_rows() {
        let rendered = render_plain(&sample_report());
        assert_eq!(
            rendered,
            concat!(
                "  size:        14.2 MiB (14,889,779 bytes)\n",
                "  pages:       412 (2.4 MiB)\n",
                "  attachments: 38 (1.7 MiB)\n",
                "  cas:         124 blobs (9.8 MiB)\n",
                "  bases:       4\n",
                "  rubbish:     2 items\n",
                "  feeds:       420 KiB\n",
                "  files:       612 total\n",
                "  duration:    1.2s\n",
            )
        );
    }

    #[test]
    fn omits_zero_bases_and_rubbish_and_handles_singular_and_zero_values() {
        let mut report = sample_report();
        report.archive_bytes = 512;
        report.pages = 0;
        report.pages_bytes = 0;
        report.attachments = 0;
        report.attachments_bytes = 0;
        report.cas_blobs = 1;
        report.cas_bytes = 17;
        report.bases = 0;
        report.rubbish_items = 0;
        report.feeds_included = false;
        report.feeds_bytes = None;
        report.total_files = 3;
        report.duration_ms = 12;

        let rendered = render_plain(&report);
        assert_eq!(
            rendered,
            concat!(
                "  size:        512 B\n",
                "  pages:       0\n",
                "  attachments: 0\n",
                "  cas:         1 blob (17 B)\n",
                "  feeds:       none\n",
                "  files:       3 total\n",
                "  duration:    12ms\n",
            )
        );

        report.cas_blobs = 0;
        report.cas_bytes = 0;
        report.rubbish_items = 1;
        let rendered_singular = render_plain(&report);
        assert!(rendered_singular.contains("  cas:         0 blobs\n"));
        assert!(rendered_singular.contains("  rubbish:     1 item\n"));
    }

    #[test]
    fn emits_ansi_when_colour_enabled_and_strips_when_disabled() {
        let report = sample_report();
        let mut styled_buf = Vec::new();
        let mut styled = anstream::AutoStream::new(&mut styled_buf, anstream::ColorChoice::Always);
        render_summary(&report, &mut styled).unwrap();
        let styled_str = String::from_utf8(styled_buf).unwrap();

        let plain_str = render_plain(&report);
        assert!(
            styled_str.contains('\x1b'),
            "expected ANSI escapes when enabled"
        );
        assert!(
            !plain_str.contains('\x1b'),
            "expected no ANSI escapes when disabled"
        );
    }

    #[test]
    fn renders_pretty_json_with_all_report_fields() {
        let report = sample_report();
        let mut buf = Vec::new();
        render_json(&report, &mut buf).unwrap();
        let raw = String::from_utf8(buf).unwrap();
        assert!(raw.ends_with('\n'));
        let parsed: serde_json::Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(
            parsed["path"],
            "/tmp/backups/clepsydra-backup-20261217T182259Z.tar"
        );
        assert_eq!(parsed["created_at"], "2026-12-17T18:22:59Z");
        assert_eq!(parsed["archive_bytes"], 14_889_779);
        assert_eq!(parsed["duration_ms"], 1_240);
        assert_eq!(parsed["pages"], 412);
        assert_eq!(parsed["pages_bytes"], 2_516_582);
        assert_eq!(parsed["attachments"], 38);
        assert_eq!(parsed["attachments_bytes"], 1_782_579);
        assert_eq!(parsed["cas_blobs"], 124);
        assert_eq!(parsed["cas_bytes"], 10_276_044);
        assert_eq!(parsed["bases"], 4);
        assert_eq!(parsed["rubbish_items"], 2);
        assert_eq!(parsed["feeds_included"], true);
        assert_eq!(parsed["feeds_bytes"], 430_080);
        assert_eq!(parsed["total_files"], 612);
    }
}
