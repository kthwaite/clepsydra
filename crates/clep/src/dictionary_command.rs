//! CLI handlers and human-readable formatter for `clep dictionary`.

use std::io::{self, Write};
use std::path::Path;

use chrono::{Local, NaiveDate};
use clep_config::{DictionarySettings, VESSEL_ACCENT as ACCENT};
use clep_dictionary::install::install_async;
use clep_dictionary::{DictionaryEntry, DictionaryStore, MatchKind, OpenStoreOutcome, WotdBand};
use owo_colors::OwoColorize;

/// Resolves `[dictionary]` settings from the active `config.toml` if present, or defaults.
pub fn load_dictionary_settings(
    cwd: &Path,
) -> Result<DictionarySettings, Box<dyn std::error::Error>> {
    if let Some(config_path) = clep_config::app_config::find_config_path(cwd) {
        let settings = clep_api::Settings::load_from(&config_path)?;
        return Ok(settings.dictionary);
    }
    Ok(DictionarySettings::default())
}

fn resolve_db_path(
    settings: &DictionarySettings,
) -> Result<std::path::PathBuf, Box<dyn std::error::Error>> {
    settings
        .resolved_db_path()
        .map_err(|msg| -> Box<dyn std::error::Error> { msg.into() })
}

fn open_ready_store(
    settings: &DictionarySettings,
) -> Result<DictionaryStore, Box<dyn std::error::Error>> {
    let db_path = resolve_db_path(settings)?;
    match DictionaryStore::open(&db_path)? {
        OpenStoreOutcome::Ready(store) => Ok(store),
        OpenStoreOutcome::Missing => Err(format!(
            "Webster's 1913 dictionary is not installed (expected at {}). Run `clep dictionary install` first.",
            db_path.display()
        )
        .into()),
        OpenStoreOutcome::NeedsRebuild { found_version } => Err(format!(
            "Webster's 1913 dictionary index at {} needs rebuild (found schema {:?}). Run `clep dictionary install --force`.",
            db_path.display(),
            found_version
        )
        .into()),
    }
}

fn parse_cli_date(raw: Option<&str>) -> Result<NaiveDate, Box<dyn std::error::Error>> {
    let Some(raw) = raw else {
        return Ok(Local::now().date_naive());
    };
    let trimmed = raw.trim();
    let bytes = trimmed.as_bytes();
    if bytes.len() == 10
        && bytes[4] == b'-'
        && bytes[7] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(idx, b)| idx == 4 || idx == 7 || b.is_ascii_digit())
        && let Ok(date) = NaiveDate::parse_from_str(trimmed, "%Y-%m-%d")
    {
        return Ok(date);
    }
    Err(format!("invalid date '{raw}': expected YYYY-MM-DD").into())
}

/// Runs `clep dictionary install [--path ...] [--force]`.
pub async fn run_install(
    settings: &DictionarySettings,
    path_override: Option<&Path>,
    force: bool,
    writer: &mut impl Write,
) -> Result<i32, Box<dyn std::error::Error>> {
    let db_path = resolve_db_path(settings)?;
    if !force && let Ok(OpenStoreOutcome::Ready(store)) = DictionaryStore::open(&db_path) {
        let meta = store.metadata();
        writeln!(
            writer,
            "{} is already installed ({} entries at {}). Pass --force to rebuild.",
            meta.bookname.truecolor(ACCENT.0, ACCENT.1, ACCENT.2),
            meta.word_count,
            db_path.display().dimmed()
        )?;
        return Ok(0);
    }

    writeln!(
        writer,
        "Installing Webster's 1913 dictionary to {}...",
        db_path.display()
    )?;
    let meta = install_async(settings, path_override, |_, _| {}).await?;
    writeln!(
        writer,
        "Installed {} ({} entries, {} WOTD candidates) at {}",
        meta.bookname.truecolor(ACCENT.0, ACCENT.1, ACCENT.2),
        meta.word_count,
        meta.wotd_pool_size,
        db_path.display()
    )?;
    Ok(0)
}

/// Runs `clep dictionary lookup <word>`.
pub fn run_lookup(
    settings: &DictionarySettings,
    word: &str,
    writer: &mut impl Write,
) -> Result<i32, Box<dyn std::error::Error>> {
    let store = open_ready_store(settings)?;
    match store.lookup(word)? {
        Ok(result) => {
            render_entry(
                &result.entry,
                Some(result.matched_via),
                &result.related,
                writer,
            )?;
            Ok(0)
        }
        Err(suggestions) => {
            writeln!(writer, "No entry found for '{word}'.")?;
            if !suggestions.is_empty() {
                writeln!(writer, "Did you mean: {}", suggestions.join(", "))?;
            }
            Ok(1)
        }
    }
}

/// Runs `clep dictionary wotd [--date YYYY-MM-DD]`.
pub fn run_wotd(
    settings: &DictionarySettings,
    date: Option<&str>,
    writer: &mut impl Write,
) -> Result<i32, Box<dyn std::error::Error>> {
    let parsed_date = parse_cli_date(date)?;
    let store = open_ready_store(settings)?;
    let wotd = store.wotd(parsed_date)?;
    let band_label = match wotd.band {
        WotdBand::Familiar => "familiar",
        WotdBand::MidTail => "mid-tail",
        WotdBand::RareGem => "rare gem",
    };
    writeln!(
        writer,
        "{}",
        format_args!("Word of the Day · {} ({band_label})", wotd.date).dimmed()
    )?;
    render_entry(&wotd.entry, None, &[], writer)?;
    Ok(0)
}

/// Formats a dictionary entry cleanly for terminal output (caller wraps `writer` in `AutoStream` for `NO_COLOR`).
pub fn render_entry(
    entry: &DictionaryEntry,
    matched_via: Option<MatchKind>,
    related: &[String],
    writer: &mut impl Write,
) -> io::Result<()> {
    write!(
        writer,
        "{}",
        entry
            .headword
            .truecolor(ACCENT.0, ACCENT.1, ACCENT.2)
            .bold()
    )?;
    if let Some(pron) = &entry.pronunciation {
        write!(writer, "  {}", format_args!("/{pron}/").dimmed())?;
    }
    if let Some(pos) = &entry.part_of_speech {
        write!(writer, "  {}", pos.italic())?;
    }
    writeln!(writer)?;

    if let Some(kind) = matched_via
        && kind != MatchKind::Exact
    {
        let label = match kind {
            MatchKind::Exact => "exact",
            MatchKind::Alias => "alias",
            MatchKind::Lemma => "lemma",
        };
        writeln!(writer, "  {}", format_args!("matched via {label}").dimmed())?;
    }

    let has_senses = entry.homographs.iter().any(|h| !h.senses.is_empty());
    if !has_senses {
        for line in entry.raw_text.lines() {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                writeln!(writer, "  {trimmed}")?;
            }
        }
    } else {
        for (idx, homograph) in entry.homographs.iter().enumerate() {
            if entry.homographs.len() > 1 {
                if idx > 0 {
                    writeln!(writer)?;
                }
                write!(writer, "  {}", homograph.headword.bold())?;
                if let Some(pron) = &homograph.pronunciation {
                    write!(writer, " {}", format_args!("/{pron}/").dimmed())?;
                }
                if let Some(pos) = &homograph.part_of_speech {
                    write!(writer, " {}", pos.italic())?;
                }
                writeln!(writer)?;
            }
            if let Some(etym) = &homograph.etymology {
                writeln!(writer, "  {}", format_args!("Etym. {etym}").dimmed())?;
            }
            for sense in &homograph.senses {
                let prefix = match &sense.number {
                    Some(num) => format!("{num}."),
                    None => "•".to_string(),
                };
                if sense.labels.is_empty() {
                    writeln!(writer, "  {prefix} {}", sense.definition)?;
                } else {
                    let labels = format!("({})", sense.labels.join(", "));
                    writeln!(
                        writer,
                        "  {prefix} {} {}",
                        labels.dimmed(),
                        sense.definition
                    )?;
                }
                for sub in &sense.sub_senses {
                    writeln!(writer, "     ({}) {}", sub.label.dimmed(), sub.definition)?;
                }
                for quote in &sense.quotes {
                    match &quote.author {
                        Some(author) => {
                            writeln!(
                                writer,
                                "     \"{}\" {}",
                                quote.text.italic(),
                                format_args!("-- {author}").dimmed()
                            )?;
                        }
                        None => {
                            writeln!(writer, "     \"{}\"", quote.text.italic())?;
                        }
                    }
                }
            }
            if let Some(note) = &homograph.synonym_note {
                writeln!(writer, "  {}", format_args!("Syn. {note}").dimmed())?;
            } else if !homograph.synonyms.is_empty() {
                writeln!(
                    writer,
                    "  {}",
                    format_args!("Syn. {}", homograph.synonyms.join(", ")).dimmed()
                )?;
            }
            if !homograph.cross_references.is_empty() {
                writeln!(
                    writer,
                    "  {}",
                    format_args!("See also: {}", homograph.cross_references.join(", ")).dimmed()
                )?;
            }
        }
    }

    if !related.is_empty() {
        writeln!(
            writer,
            "  {}",
            format_args!("Related: {}", related.join(", ")).dimmed()
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn write_fixture(dir: &Path) {
        std::fs::create_dir_all(dir).unwrap();
        let mut dict_bytes = Vec::new();
        let mut idx_bytes = Vec::new();
        for (word, def) in [
            (
                "Apricity",
                "Apricity, n. Etym: [L. apricitas.] 1. The warmth of the sun in winter, a genial and cheering mildness of weather.\n\"Sweet apricity of December noons.\" --Cockeram.\n[1913 Webster]",
            ),
            (
                "Halcyon",
                "Halcyon, n. Etym: [L., fr. Gr. kingfisher.] 1. (Poet.) A fabled bird supposed to breed in a nest floating on the sea at the winter solstice.\n\"And birds of calm sit brooding on the charmed wave.\" --Milton.\n[1913 Webster]",
            ),
        ] {
            let offset = dict_bytes.len() as u32;
            dict_bytes.extend_from_slice(def.as_bytes());
            let size = (dict_bytes.len() as u32) - offset;
            idx_bytes.extend_from_slice(word.as_bytes());
            idx_bytes.push(0);
            idx_bytes.extend_from_slice(&offset.to_be_bytes());
            idx_bytes.extend_from_slice(&size.to_be_bytes());
        }
        std::fs::write(
            dir.join("web1913.ifo"),
            format!(
                "StarDict's dict ifo file\nversion=2.4.2\nwordcount=2\nidxfilesize={}\nbookname=Webster's 1913\nsametypesequence=m\n",
                idx_bytes.len()
            ),
        )
        .unwrap();
        std::fs::write(dir.join("web1913.idx"), &idx_bytes).unwrap();
        std::fs::write(dir.join("web1913.dict"), &dict_bytes).unwrap();
    }

    fn settings_for(tmp: &Path, src: Option<PathBuf>) -> DictionarySettings {
        DictionarySettings {
            db_path: Some(tmp.join("web1913.db")),
            source_path: src,
            source_url: None,
            wotd_seed: Some(7),
        }
    }

    #[tokio::test]
    async fn install_indexes_local_fixture_and_skips_unless_forced() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("stardict");
        write_fixture(&src);
        let settings = settings_for(tmp.path(), None);

        let mut out = Vec::new();
        {
            let mut stream = anstream::AutoStream::new(&mut out, anstream::ColorChoice::Never);
            let code = run_install(&settings, Some(&src), false, &mut stream)
                .await
                .unwrap();
            assert_eq!(code, 0);
        }
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains("Installed Webster's 1913 (2 entries"));

        let mut out2 = Vec::new();
        {
            let mut stream = anstream::AutoStream::new(&mut out2, anstream::ColorChoice::Never);
            let code = run_install(&settings, None, false, &mut stream)
                .await
                .unwrap();
            assert_eq!(code, 0);
        }
        assert!(
            String::from_utf8(out2)
                .unwrap()
                .contains("already installed")
        );

        let mut out3 = Vec::new();
        {
            let mut stream = anstream::AutoStream::new(&mut out3, anstream::ColorChoice::Never);
            let code = run_install(&settings, Some(&src), true, &mut stream)
                .await
                .unwrap();
            assert_eq!(code, 0);
        }
        assert!(
            String::from_utf8(out3)
                .unwrap()
                .contains("Installed Webster's 1913")
        );
    }

    #[tokio::test]
    async fn lookup_respects_no_color_and_handles_misses() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("stardict");
        write_fixture(&src);
        let settings = settings_for(tmp.path(), Some(src));
        let mut sink = Vec::new();
        run_install(&settings, None, false, &mut sink)
            .await
            .unwrap();

        let mut styled = Vec::new();
        {
            let mut stream = anstream::AutoStream::new(&mut styled, anstream::ColorChoice::Always);
            assert_eq!(run_lookup(&settings, "halcyon", &mut stream).unwrap(), 0);
        }
        let styled_str = String::from_utf8(styled).unwrap();
        assert!(styled_str.contains("\u{1b}["));

        let mut plain = Vec::new();
        {
            let mut stream = anstream::AutoStream::new(&mut plain, anstream::ColorChoice::Never);
            assert_eq!(run_lookup(&settings, "halcyon", &mut stream).unwrap(), 0);
        }
        let plain_str = String::from_utf8(plain).unwrap();
        assert!(!plain_str.contains("\u{1b}["));
        assert!(plain_str.contains("Halcyon"));
        assert!(plain_str.contains("fabled bird"));

        let mut miss = Vec::new();
        {
            let mut stream = anstream::AutoStream::new(&mut miss, anstream::ColorChoice::Never);
            assert_eq!(run_lookup(&settings, "Halcy", &mut stream).unwrap(), 1);
        }
        let miss_str = String::from_utf8(miss).unwrap();
        assert!(miss_str.contains("Did you mean: Halcyon"));
    }

    #[tokio::test]
    async fn wotd_renders_for_date_and_rejects_invalid_date() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("stardict");
        write_fixture(&src);
        let settings = settings_for(tmp.path(), Some(src));
        let mut sink = Vec::new();
        run_install(&settings, None, false, &mut sink)
            .await
            .unwrap();

        let mut out = Vec::new();
        {
            let mut stream = anstream::AutoStream::new(&mut out, anstream::ColorChoice::Never);
            assert_eq!(
                run_wotd(&settings, Some("2026-12-01"), &mut stream).unwrap(),
                0
            );
        }
        let text = String::from_utf8(out).unwrap();
        assert!(text.contains("Word of the Day · 2026-12-01"));

        let mut err_out = Vec::new();
        assert!(run_wotd(&settings, Some("not-a-date"), &mut err_out).is_err());
        assert!(run_wotd(&settings, Some("+202-01-01"), &mut err_out).is_err());
    }

    #[test]
    fn uninstalled_lookup_and_wotd_return_actionable_error() {
        let tmp = tempfile::tempdir().unwrap();
        let settings = settings_for(tmp.path(), None);
        let mut out = Vec::new();
        let lookup_err = run_lookup(&settings, "halcyon", &mut out).unwrap_err();
        assert!(lookup_err.to_string().contains("clep dictionary install"));

        let wotd_err = run_wotd(&settings, Some("2026-12-01"), &mut out).unwrap_err();
        assert!(wotd_err.to_string().contains("clep dictionary install"));
    }
}
